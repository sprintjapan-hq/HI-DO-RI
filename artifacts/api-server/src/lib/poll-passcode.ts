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

const PASSCODE_COOKIE_SECRET = process.env.PASSCODE_COOKIE_SECRET;
if (!PASSCODE_COOKIE_SECRET) {
  console.warn(
    "[WARN] PASSCODE_COOKIE_SECRET is not set. Passcode protection will not work."
  );
}

const verificationRateLimits = new Map<
  string,
  { failureCount: number; resetAt: number }
>();

const MAX_FAILURES_PER_WINDOW = 10;
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;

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
  if (!PASSCODE_COOKIE_SECRET) {
    throw new Error("PASSCODE_COOKIE_SECRET is not configured");
  }

  const expiresAt = Date.now() + COOKIE_MAX_AGE_MS;
  const payload = `${shareId}|${passcodeVersion}|${expiresAt}`;
  const signature = createHmac("sha256", PASSCODE_COOKIE_SECRET)
    .update(payload)
    .digest("base64url");

  return `${payload}|${signature}`;
}

export function verifyPasscodeCookie(
  cookieValue: string,
  shareId: string,
  currentVersion: number
): boolean {
  if (!PASSCODE_COOKIE_SECRET) {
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
  const expectedSignature = createHmac("sha256", PASSCODE_COOKIE_SECRET)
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
  const key = `${shareId}:${clientIp}`;
  const now = Date.now();
  const limit = verificationRateLimits.get(key);

  if (!limit || now >= limit.resetAt) {
    return { allowed: true };
  }

  if (limit.failureCount >= MAX_FAILURES_PER_WINDOW) {
    const resetInSeconds = Math.ceil((limit.resetAt - now) / 1000);
    return { allowed: false, resetInSeconds };
  }

  return { allowed: true };
}

export function recordVerificationFailure(shareId: string, clientIp: string) {
  const key = `${shareId}:${clientIp}`;
  const now = Date.now();
  const limit = verificationRateLimits.get(key);

  if (!limit || now >= limit.resetAt) {
    verificationRateLimits.set(key, {
      failureCount: 1,
      resetAt: now + RATE_LIMIT_WINDOW_MS,
    });
  } else {
    limit.failureCount++;
  }
}

export function getClientIp(req: Request): string {
  const forwarded = req.header("x-forwarded-for");
  if (forwarded) {
    return forwarded.split(",")[0].trim();
  }
  return req.socket.remoteAddress || "unknown";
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

  res.status(401).json({
    error: "この出欠表は合言葉が必要です。",
    code: "PASSCODE_REQUIRED",
  });
  res.setHeader("X-Robots-Tag", "noindex");
  res.setHeader("Cache-Control", "private, no-store");
  return { allowed: false };
}
