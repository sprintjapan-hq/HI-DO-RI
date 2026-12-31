export type PollCreatedNotification = {
  title: string;
  candidateCount: number;
  createdAt: Date;
  hasPasscode: boolean;
};

const jstFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Tokyo",
  year: "numeric",
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function formatJst(date: Date): string {
  const parts = Object.fromEntries(
    jstFormatter.formatToParts(date).map((part) => [part.type, part.value]),
  );
  return `${parts.year}年${Number(parts.month)}月${Number(parts.day)}日 ${parts.hour}:${parts.minute}（JST）`;
}

export function buildPollCreatedMessage(input: PollCreatedNotification): string {
  const prefix = input.title.includes("hd-verify") ? "[テスト] " : "";
  // Titles are user input: prevent Slack mentions and injected links.
  const title = input.title
    .replace(/[\r\n\u2028\u2029]+/g, " ")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  return [
    `${prefix}HI-DO-RIで新しい出欠表が作られました`,
    `イベント名：${title}`,
    `候補日：${input.candidateCount}件`,
    `作成日時：${formatJst(input.createdAt)}`,
    ...(input.hasPasscode ? ["合言葉あり"] : []),
  ].join("\n");
}
