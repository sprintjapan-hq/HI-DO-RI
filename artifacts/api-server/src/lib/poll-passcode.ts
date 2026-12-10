import { randomBytes, scrypt, timingSafeEqual, createHmac } from "node:crypto";
import type { Request, Response } from "express";
import { db, pollsTable } from "@workspace/db";
import { eq } from "drizzle-orm";

const SCRYPT_COST = 16384;
const SCRYPT_BLOCK_SIZE = 8;
const SCRYPT_PARALLELISM = 1;
const SCRYPT_KEY_LENGTH = 32;
const SCRYPT_SALT_LENGTH = 16;

const COOKIE_MAX_AGE_DAYS = 7;
const COOKIE_MAX_AGE_MS = COOKIE_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;

function getCookieSecret(): string | undefined {
  return process.env.PASSCODE_COOKIE_SECRET || undefined;
}

if (!getCookieSecret()) {
  console.warn(
    "[WARN] PASSCODE_COOKIE_SECRET is not set. Setting or verifying a passcode returns 503 until it is configured."
  );
}

/** True when passcodes can be set and verified (cookie signing secret present). */
export function isPasscodeConfigured(): boolean {
  return !!getCookieSecret();
}

/** Responds 503 (JSON) when the signing secret is missing. Returns true if it responded. */
export function respondIfPasscodeUnavailable(res: Response): boolean {
  if (isPasscodeConfigured()) return false;
  res.setHeader("Cache-Control", "no-store");
  res.status(503).json({
    error: "合言葉の機能がいま使えません。しばらくしてからもう一度お試しください。",
    code: "PASSCODE_UNAVAILABLE",
  });
  return true;
}

/** Headers for anything that belongs to a passcode-protected poll. Must be set BEFORE res.json(). */
export function applyProtectedPollHeaders(res: Response) {
  res.setHeader("X-Robots-Tag", "noindex");
  res.setHeader("Cache-Control", "private, no-store");
}

// Failed-passcode limits (in memory, per server instance; reset on restart):
//  - per poll + client IP: 10 failures / 15 min -> 429 for that IP on that poll
//  - per poll (all IPs):   50 failures / 15 min -> 429 for everyone on that poll
//    (stops a botnet or rotating IPs; the cost is that an attacker can temporarily lock
//    participants out of one poll, but never gets in)
type FailureWindow = { failureCount: number; resetAt: number };
const ipFailureWindows = new Map<string, FailureWindow>();
const pollFailureWindows = new Map<string, FailureWindow>();

const MAX_FAILURES_PER_IP_PER_WINDOW = 10;
const MAX_FAILURES_PER_POLL_PER_WINDOW = 50;
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
let lastPrunedAt = 0;

function pruneFailureWindows(now: number) {
  if (now - lastPrunedAt < 60_000) return;
  lastPrunedAt = now;
  for (const map of [ipFailureWindows, pollFailureWindows]) {
    for (const [key, window] of map) {
      if (now >= window.resetAt) map.delete(key);
    }
  }
}

export function hashPasscode(passcode: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const salt = randomBytes(SCRYPT_SALT_LENGTH);
    scrypt(
      passcode,
      salt,
      SCRYPT_KEY_LENGTH,
      {
        N: SCRYPT_COST,
        r: SCRYPT_BLOCK_SIZE,
        p: SCRYPT_PARALLELISM,
      },
      (err, derivedKey) => {
        if (err) {
          reject(err);
        } else {
          const hash = `scrypt$${SCRYPT_COST}$${SCRYPT_BLOCK_SIZE}$${SCRYPT_PARALLELISM}$${salt.toString("base64")}$${derivedKey.toString("base64")}`;
          resolve(hash);
        }
      }
    );
  });
}

export function verifyPasscode(
  passcode: string,
  hash: string
): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const parts = hash.split("$");
    if (parts.length !== 6 || parts[0] !== "scrypt") {
      resolve(false);
      return;
    }

    const N = parseInt(parts[1], 10);
    const r = parseInt(parts[2], 10);
    const p = parseInt(parts[3], 10);
    const salt = Buffer.from(parts[4], "base64");
    const storedKey = Buffer.from(parts[5], "base64");

    scrypt(passcode, salt, storedKey.length, { N, r, p }, (err, derivedKey) => {
      if (err) {
        reject(err);
      } else {
        try {
          const match =
            derivedKey.length === storedKey.length &&
            timingSafeEqual(derivedKey, storedKey);
          resolve(match);
        } catch {
          resolve(false);
        }
      }
    });
  });
}

export function signPasscodeCookie(
  shareId: string,
  passcodeVersion: number
): string {
  const secret = getCookieSecret();
  if (!secret) {
    throw new Error("PASSCODE_COOKIE_SECRET is not configured");
  }

  const expiresAt = Date.now() + COOKIE_MAX_AGE_MS;
  const payload = `${shareId}|${passcodeVersion}|${expiresAt}`;
  const signature = createHmac("sha256", secret)
    .update(payload)
    .digest("base64url");

  return `${payload}|${signature}`;
}

export function verifyPasscodeCookie(
  cookieValue: string,
  shareId: string,
  currentVersion: number
): boolean {
  const secret = getCookieSecret();
  if (!secret) {
    return false;
  }

  const parts = cookieValue.split("|");
  if (parts.length !== 4) {
    return false;
  }

  const [cookieShareId, versionStr, expiresAtStr, signature] = parts;
  const version = parseInt(versionStr, 10);
  const expiresAt = parseInt(expiresAtStr, 10);

  if (cookieShareId !== shareId) {
    return false;
  }

  if (version !== currentVersion) {
    return false;
  }

  if (Date.now() >= expiresAt) {
    return false;
  }

  const payload = `${cookieShareId}|${versionStr}|${expiresAtStr}`;
  const expectedSignature = createHmac("sha256", secret)
    .update(payload)
    .digest("base64url");

  try {
    const sigBuffer = Buffer.from(signature);
    const expectedBuffer = Buffer.from(expectedSignature);
    return (
      sigBuffer.length === expectedBuffer.length &&
      timingSafeEqual(sigBuffer, expectedBuffer)
    );
  } catch {
    return false;
  }
}

export function checkVerificationRateLimit(
  shareId: string,
  clientIp: string
): { allowed: boolean; resetInSeconds?: number } {
  const now = Date.now();
  pruneFailureWindows(now);
  const blocked: number[] = [];

  const pollWindow = pollFailureWindows.get(shareId);
  if (
    pollWindow &&
    now < pollWindow.resetAt &&
    pollWindow.failureCount >= MAX_FAILURES_PER_POLL_PER_WINDOW
  ) {
    blocked.push(pollWindow.resetAt);
  }

  const ipWindow = ipFailureWindows.get(`${shareId}:${clientIp}`);
  if (
    ipWindow &&
    now < ipWindow.resetAt &&
    ipWindow.failureCount >= MAX_FAILURES_PER_IP_PER_WINDOW
  ) {
    blocked.push(ipWindow.resetAt);
  }

  if (blocked.length === 0) return { allowed: true };
  return {
    allowed: false,
    resetInSeconds: Math.ceil((Math.max(...blocked) - now) / 1000),
  };
}

function bumpFailure(map: Map<string, FailureWindow>, key: string, now: number) {
  const window = map.get(key);
  if (!window || now >= window.resetAt) {
    map.set(key, { failureCount: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
  } else {
    window.failureCount++;
  }
}

export function recordVerificationFailure(shareId: string, clientIp: string) {
  const now = Date.now();
  bumpFailure(ipFailureWindows, `${shareId}:${clientIp}`, now);
  bumpFailure(pollFailureWindows, shareId, now);
}

/**
 * Client IP for rate limiting. Relies on Express "trust proxy" (see app.ts), so this is the
 * address added by our trusted proxy, never a value the client put at the front of
 * X-Forwarded-For.
 */
export function getClientIp(req: Request): string {
  return req.ip || req.socket.remoteAddress || "unknown";
}

export async function requirePollAccess(
  shareId: string,
  viewerUserId: string | null,
  req: Request,
  res: Response
): Promise<
  | { allowed: true; poll: typeof pollsTable.$inferSelect }
  | { allowed: false }
> {
  const [poll] = await db
    .select()
    .from(pollsTable)
    .where(eq(pollsTable.shareId, shareId))
    .limit(1);

  if (!poll) {
    res.status(404).json({ error: "出欠表が見つかりません。" });
    return { allowed: false };
  }

  if (!poll.passcodeHash) {
    return { allowed: true, poll };
  }

  if (viewerUserId && poll.ownerUserId === viewerUserId) {
    return { allowed: true, poll };
  }

  const cookieName = `hidori_pc_${shareId}`;
  const cookieValue = req.cookies?.[cookieName];

  if (
    cookieValue &&
    verifyPasscodeCookie(cookieValue, shareId, poll.passcodeVersion)
  ) {
    return { allowed: true, poll };
  }

  applyProtectedPollHeaders(res);
  res.status(401).json({
    error: "この出欠表は合言葉が必要です。",
    code: "PASSCODE_REQUIRED",
  });
  return { allowed: false };
}
