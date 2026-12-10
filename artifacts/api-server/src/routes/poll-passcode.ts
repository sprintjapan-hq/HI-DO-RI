import { Router, type IRouter } from "express";
import { eq } from "drizzle-orm";
import { getAuth } from "@clerk/express";
import { db, pollsTable } from "@workspace/db";
import {
  hashPasscode,
  verifyPasscode,
  signPasscodeCookie,
  checkVerificationRateLimit,
  recordVerificationFailure,
  getClientIp,
} from "../lib/poll-passcode";

const router: IRouter = Router();

function getRequestUserId(req: Parameters<typeof getAuth>[0]) {
  if (process.env.NODE_ENV === "test") {
    return req.header("X-Test-User-Id") ?? null;
  }
  return getAuth(req).userId;
}

router.put("/polls/:shareId/passcode", async (req, res): Promise<void> => {
  const userId = getRequestUserId(req);
  if (!userId) {
    res.status(401).json({
      error: "合言葉の設定には主催者ログインが必要です。",
    });
    return;
  }

  const { shareId } = req.params;
  const { passcode } = req.body;

  if (typeof passcode !== "string") {
    res.status(400).json({ error: "合言葉を入力してください。" });
    return;
  }

  const trimmed = passcode.trim();
  if (trimmed.length < 4 || trimmed.length > 32) {
    res
      .status(400)
      .json({ error: "合言葉は4文字以上32文字以下で入力してください。" });
    return;
  }

  if (!process.env.PASSCODE_COOKIE_SECRET) {
    res.status(500).json({
      error:
        "合言葉機能が利用できません。サーバー管理者にお問い合わせください。",
    });
    console.error(
      "[ERROR] Cannot set passcode: PASSCODE_COOKIE_SECRET is not configured"
    );
    return;
  }

  const [poll] = await db
    .select()
    .from(pollsTable)
    .where(eq(pollsTable.shareId, shareId))
    .limit(1);

  if (!poll) {
    res.status(404).json({ error: "出欠表が見つかりません。" });
    return;
  }

  if (poll.ownerUserId !== userId) {
    res.status(403).json({
      error: "この操作は主催者のみ実行できます。",
    });
    return;
  }

  const hash = await hashPasscode(trimmed);
  const newVersion = poll.passcodeVersion + 1;

  await db
    .update(pollsTable)
    .set({
      passcodeHash: hash,
      passcodeVersion: newVersion,
    })
    .where(eq(pollsTable.id, poll.id));

  res.json({
    success: true,
    message: "合言葉を設定しました。",
  });
});

router.delete("/polls/:shareId/passcode", async (req, res): Promise<void> => {
  const userId = getRequestUserId(req);
  if (!userId) {
    res.status(401).json({
      error: "合言葉の削除には主催者ログインが必要です。",
    });
    return;
  }

  const { shareId } = req.params;

  const [poll] = await db
    .select()
    .from(pollsTable)
    .where(eq(pollsTable.shareId, shareId))
    .limit(1);

  if (!poll) {
    res.status(404).json({ error: "出欠表が見つかりません。" });
    return;
  }

  if (poll.ownerUserId !== userId) {
    res.status(403).json({
      error: "この操作は主催者のみ実行できます。",
    });
    return;
  }

  const newVersion = poll.passcodeVersion + 1;

  await db
    .update(pollsTable)
    .set({
      passcodeHash: null,
      passcodeVersion: newVersion,
    })
    .where(eq(pollsTable.id, poll.id));

  res.json({
    success: true,
    message: "合言葉を削除しました。",
  });
});

router.post(
  "/polls/:shareId/passcode/verify",
  async (req, res): Promise<void> => {
    const { shareId } = req.params;
    const { passcode } = req.body;

    if (typeof passcode !== "string" || !passcode.trim()) {
      res.status(400).json({ error: "合言葉を入力してください。" });
      return;
    }

    const clientIp = getClientIp(req);
    const rateLimit = checkVerificationRateLimit(shareId, clientIp);

    if (!rateLimit.allowed) {
      res.status(429).json({
        error: `入力の回数が多すぎます。${rateLimit.resetInSeconds}秒ほどおいてからお試しください。`,
      });
      return;
    }

    const [poll] = await db
      .select()
      .from(pollsTable)
      .where(eq(pollsTable.shareId, shareId))
      .limit(1);

    if (!poll) {
      res.status(404).json({ error: "出欠表が見つかりません。" });
      return;
    }

    if (!poll.passcodeHash) {
      res.status(400).json({ error: "この出欠表に合言葉は設定されていません。" });
      return;
    }

    const isValid = await verifyPasscode(passcode.trim(), poll.passcodeHash);

    if (!isValid) {
      recordVerificationFailure(shareId, clientIp);
      res.status(401).json({ error: "合言葉が違います。" });
      return;
    }

    const cookieValue = signPasscodeCookie(shareId, poll.passcodeVersion);
    const cookieName = `hidori_pc_${shareId}`;

    res.cookie(cookieName, cookieValue, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: 7 * 24 * 60 * 60 * 1000,
    });

    res.json({
      success: true,
      message: "合言葉が正しいです。",
    });
  }
);

export default router;
