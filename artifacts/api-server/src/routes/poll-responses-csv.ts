import { Router, type IRouter } from "express";
import { eq } from "drizzle-orm";
import { getAuth } from "@clerk/express";
import {
  db,
  pollsTable,
  pollCandidatesTable,
  pollResponsesTable,
} from "@workspace/db";

const router: IRouter = Router();

function getRequestUserId(req: Parameters<typeof getAuth>[0]) {
  if (process.env.NODE_ENV === "test") {
    return req.header("X-Test-User-Id") ?? null;
  }
  const { userId } = getAuth(req);
  return userId;
}

const BOM = "\uFEFF";

function escapeCSV(value: string): string {
  if (value.includes(",") || value.includes('"') || value.includes("\n") || value.includes("\r")) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function preventFormulaInjection(value: string): string {
  if (value.length > 0 && /^[=+\-@\t]/.test(value)) {
    return "'" + value;
  }
  return value;
}

function formatDateTimeJST(date: Date): string {
  const jstOffset = 9 * 60;
  const utcTime = date.getTime();
  const jstTime = new Date(utcTime + jstOffset * 60 * 1000);
  
  const year = jstTime.getUTCFullYear();
  const month = String(jstTime.getUTCMonth() + 1).padStart(2, "0");
  const day = String(jstTime.getUTCDate()).padStart(2, "0");
  const hours = String(jstTime.getUTCHours()).padStart(2, "0");
  const minutes = String(jstTime.getUTCMinutes()).padStart(2, "0");
  
  return `${year}/${month}/${day} ${hours}:${minutes}`;
}

function answerToSymbol(answer: "yes" | "maybe" | "no" | undefined | null): string {
  if (answer === "yes") return "○";
  if (answer === "maybe") return "△";
  if (answer === "no") return "×";
  return "―";
}

router.get("/polls/:shareId/responses.csv", async (req, res): Promise<void> => {
  const { shareId } = req.params;
  
  if (!shareId || typeof shareId !== "string" || shareId.length === 0) {
    res.status(400).json({ error: "shareIdが正しくありません。" });
    return;
  }
  
  const userId = getRequestUserId(req);
  
  if (!userId) {
    res.status(401).json({ error: "CSVのダウンロードには主催者ログインが必要です。" });
    return;
  }
  
  const [poll] = await db
    .select()
    .from(pollsTable)
    .where(eq(pollsTable.shareId, shareId))
    .for("update");
  
  if (!poll) {
    res.status(404).json({ error: "イベントが見つかりません。" });
    return;
  }
  
  if (poll.ownerUserId !== userId) {
    res.status(403).json({ error: "この出欠表の回答をダウンロードする権限がありません。" });
    return;
  }
  
  const isClosed =
    poll.confirmedCandidateId !== null ||
    (poll.deadline !== null && poll.deadline.getTime() <= Date.now());
  
  if (!isClosed) {
    res.status(409).json({ error: "締め切ったあとにダウンロードできます。" });
    return;
  }
  
  const candidates = await db
    .select()
    .from(pollCandidatesTable)
    .where(eq(pollCandidatesTable.pollId, poll.id))
    .orderBy(pollCandidatesTable.position);
  
  const responses = await db
    .select()
    .from(pollResponsesTable)
    .where(eq(pollResponsesTable.pollId, poll.id))
    .orderBy(pollResponsesTable.createdAt);
  
  const lines: string[] = [];
  
  if (candidates.length === 1) {
    const header = ["名前", "参加可否", "コメント", "回答日時"]
      .map(h => escapeCSV(preventFormulaInjection(h)))
      .join(",");
    lines.push(header);
    
    for (const response of responses) {
      const name = escapeCSV(preventFormulaInjection(response.name));
      const answer = answerToSymbol(response.answers[0]);
      const comment = response.comment ? escapeCSV(preventFormulaInjection(response.comment)) : "";
      const dateTime = formatDateTimeJST(response.updatedAt);
      
      lines.push([name, answer, comment, dateTime].join(","));
    }
  } else {
    const candidateHeaders = candidates.map(c => {
      let label = c.label;
      if (poll.confirmedCandidateId === c.id) {
        label += "（確定）";
      }
      return escapeCSV(preventFormulaInjection(label));
    });
    
    const header = ["名前", ...candidateHeaders, "コメント", "回答日時"].join(",");
    lines.push(header);
    
    for (const response of responses) {
      const name = escapeCSV(preventFormulaInjection(response.name));
      const answers = candidates.map((_, index) => answerToSymbol(response.answers[index]));
      const comment = response.comment ? escapeCSV(preventFormulaInjection(response.comment)) : "";
      const dateTime = formatDateTimeJST(response.updatedAt);
      
      lines.push([name, ...answers, comment, dateTime].join(","));
    }
  }
  
  const csv = BOM + lines.join("\r\n");
  
  const now = new Date();
  const jstOffset = 9 * 60;
  const jstNow = new Date(now.getTime() + jstOffset * 60 * 1000);
  const dateStr = jstNow.toISOString().slice(0, 16).replace(/[-:T]/g, (m) => {
    if (m === "T") return "-";
    return "";
  });
  
  const filename = `hidori-responses-${shareId}-${dateStr}.csv`;
  
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.setHeader("Cache-Control", "private, no-store");
  res.send(csv);
});

export default router;
