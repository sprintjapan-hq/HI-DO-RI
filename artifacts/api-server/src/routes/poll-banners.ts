import { Router, type IRouter } from "express";
import { eq } from "drizzle-orm";
import { getAuth } from "@clerk/express";
import sharp, { type Metadata } from "sharp";
import {
  db,
  pollBannersTable,
  pollsTable,
} from "@workspace/db";
import {
  GetPollBannerParams,
  UploadPollBannerParams,
  DeletePollBannerParams,
  type PollBannerResult as PollBannerResultType,
} from "@workspace/api-zod";
import { requirePollAccess } from "../lib/poll-passcode";

const router: IRouter = Router();

const MAX_BANNER_SIZE_BYTES = 5 * 1024 * 1024; // 5MB
const MAX_BANNER_DIMENSION = 10000; // Prevent memory bombs
const TARGET_MAX_WIDTH = 1200;
const TARGET_MAX_HEIGHT = 630;
const MAX_BANNER_OPERATIONS_PER_HOUR = 20; // Per poll/user

// Simple in-memory rate limiter for banner operations
const bannerRateLimits = new Map<string, { count: number; resetAt: number }>();

function checkBannerRateLimit(pollId: number, userId: string): boolean {
  const key = `${pollId}:${userId}`;
  const now = Date.now();
  const limit = bannerRateLimits.get(key);
  
  if (!limit || now >= limit.resetAt) {
    bannerRateLimits.set(key, { count: 1, resetAt: now + 60 * 60 * 1000 }); // 1 hour
    return true;
  }
  
  if (limit.count >= MAX_BANNER_OPERATIONS_PER_HOUR) {
    return false;
  }
  
  limit.count++;
  return true;
}

// File type detection by magic bytes
const FILE_SIGNATURES = {
  'image/jpeg': [
    [0xFF, 0xD8, 0xFF],
  ],
  'image/png': [
    [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A],
  ],
  'image/webp': [
    // RIFF....WEBP
    [0x52, 0x49, 0x46, 0x46, null, null, null, null, 0x57, 0x45, 0x42, 0x50],
  ],
} as const;

function detectImageType(buffer: Buffer): string | null {
  for (const [mimeType, signatures] of Object.entries(FILE_SIGNATURES)) {
    for (const signature of signatures) {
      let matches = true;
      for (let i = 0; i < signature.length; i++) {
        if (signature[i] !== null && buffer[i] !== signature[i]) {
          matches = false;
          break;
        }
      }
      if (matches) {
        return mimeType;
      }
    }
  }
  return null;
}

function getRequestUserId(req: Parameters<typeof getAuth>[0]) {
  if (process.env.NODE_ENV === "test") {
    return req.header("X-Test-User-Id") ?? null;
  }
  return getAuth(req).userId;
}

router.get("/polls/:shareId/banner", async (req, res): Promise<void> => {
  const params = GetPollBannerParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "共有URLが正しくありません。" });
    return;
  }

  const accessCheck = await requirePollAccess(
    params.data.shareId,
    getRequestUserId(req),
    req,
    res
  );
  if (!accessCheck.allowed) {
    return;
  }

  const [banner] = await db
    .select()
    .from(pollBannersTable)
    .where(eq(pollBannersTable.pollId, accessCheck.poll.id))
    .limit(1);

  if (!banner) {
    res.status(404).json({ error: "バナー画像が設定されていません。" });
    return;
  }

  res.setHeader("Content-Type", banner.contentType);
  
  if (accessCheck.poll.passcodeHash) {
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Robots-Tag", "noindex");
  } else {
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
  }
  
  res.setHeader("ETag", `"${banner.updatedAt.getTime()}"`);
  res.send(banner.data);
});

router.put("/polls/:shareId/banner", async (req, res): Promise<void> => {
  const userId = getRequestUserId(req);
  if (!userId) {
    res.status(401).json({ error: "バナー画像の設定には主催者ログインが必要です。" });
    return;
  }

  const params = UploadPollBannerParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "共有URLが正しくありません。" });
    return;
  }

  // Read raw body as buffer (Express raw middleware should be applied)
  const buffer = req.body as Buffer;
  
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    res.status(400).json({ error: "画像データが送信されていません。" });
    return;
  }

  if (buffer.length > MAX_BANNER_SIZE_BYTES) {
    res.status(413).json({ error: "画像のサイズが大きすぎます。5MB以下の画像を選んでください。" });
    return;
  }

  // Detect actual image type by magic bytes
  const detectedType = detectImageType(buffer);
  if (!detectedType || !['image/jpeg', 'image/png', 'image/webp'].includes(detectedType)) {
    res.status(400).json({ error: "この形式の画像は使えません。JPEG・PNG・WebPの画像を選んでください。" });
    return;
  }

  const [poll] = await db
    .select({ id: pollsTable.id, ownerUserId: pollsTable.ownerUserId })
    .from(pollsTable)
    .where(eq(pollsTable.shareId, params.data.shareId))
    .limit(1);

  if (!poll) {
    res.status(404).json({ error: "出欠表が見つかりません。" });
    return;
  }

  if (poll.ownerUserId !== userId) {
    res.status(403).json({ error: "この出欠表のバナー画像を設定する権限がありません。" });
    return;
  }

  // Rate limit check
  if (!checkBannerRateLimit(poll.id, userId)) {
    res.status(429).json({ error: "短い時間に画像の変更が続いたため、いったん受け付けを止めています。しばらく時間をおいてから、もう一度お試しください。" });
    return;
  }

  let processedBuffer: Buffer;
  let metadata: Metadata;

  try {
    const image = sharp(buffer, { 
      limitInputPixels: MAX_BANNER_DIMENSION * MAX_BANNER_DIMENSION,
      sequentialRead: true,
    });
    
    metadata = await image.metadata();
    
    if (!metadata.width || !metadata.height) {
      res.status(400).json({ error: "画像を読み込めませんでした。別の画像を選ぶか、もう一度お試しください。" });
      return;
    }

    // Auto-rotate based on EXIF, strip ALL metadata including GPS
    processedBuffer = await image
      .rotate() // Auto-rotate based on EXIF orientation
      .resize(TARGET_MAX_WIDTH, TARGET_MAX_HEIGHT, {
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: 85, effort: 4 }) // Always convert to WebP for consistency
      .toBuffer();

    metadata = await sharp(processedBuffer).metadata();
  } catch (error) {
    req.log.error({ err: error }, "Failed to process banner image");
    res.status(400).json({ error: "画像を読み込めませんでした。別の画像を選ぶか、もう一度お試しください。" });
    return;
  }

  const now = new Date();
  
  try {
    await db
      .insert(pollBannersTable)
      .values({
        pollId: poll.id,
        data: processedBuffer,
        contentType: 'image/webp',
        byteSize: processedBuffer.length,
        width: metadata.width!,
        height: metadata.height!,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: pollBannersTable.pollId,
        set: {
          data: processedBuffer,
          contentType: 'image/webp',
          byteSize: processedBuffer.length,
          width: metadata.width!,
          height: metadata.height!,
          updatedAt: now,
        },
      });

    const result: PollBannerResultType = {
      success: true,
      updatedAt: now,
    };
    res.status(200).json(result);
  } catch (error) {
    req.log.error({ err: error, pollId: poll.id }, "Failed to save banner");
    res.status(500).json({ error: "画像の保存に失敗しました。もう一度お試しください。" });
  }
});

router.delete("/polls/:shareId/banner", async (req, res): Promise<void> => {
  const userId = getRequestUserId(req);
  if (!userId) {
    res.status(401).json({ error: "バナー画像の削除には主催者ログインが必要です。" });
    return;
  }

  const params = DeletePollBannerParams.safeParse(req.params);
  if (!params.success) {
    res.status(400).json({ error: "共有URLが正しくありません。" });
    return;
  }

  const [poll] = await db
    .select({ id: pollsTable.id, ownerUserId: pollsTable.ownerUserId })
    .from(pollsTable)
    .where(eq(pollsTable.shareId, params.data.shareId))
    .limit(1);

  if (!poll) {
    res.status(404).json({ error: "出欠表が見つかりません。" });
    return;
  }

  if (poll.ownerUserId !== userId) {
    res.status(403).json({ error: "この出欠表のバナー画像を削除する権限がありません。" });
    return;
  }

  // Rate limit check
  if (!checkBannerRateLimit(poll.id, userId)) {
    res.status(429).json({ error: "短い時間に画像の変更が続いたため、いったん受け付けを止めています。しばらく時間をおいてから、もう一度お試しください。" });
    return;
  }

  await db
    .delete(pollBannersTable)
    .where(eq(pollBannersTable.pollId, poll.id));

  res.status(204).send();
});

export default router;
