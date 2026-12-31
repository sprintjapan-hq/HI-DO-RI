import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { buildPollCreatedMessage } from "../src/lib/poll-created-message.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hidori-poll-slack-"));
const logFile = path.join(dir, "messages.jsonl");
const modeFile = path.join(dir, "mode");
const preload = new URL("./helpers/poll-created-slack-mock.mjs", import.meta.url);
fs.writeFileSync(logFile, "");
fs.writeFileSync(modeFile, "ok");

const created = new Date("2026-12-31T15:05:00.000Z");
const input = { title: "新年会", candidateCount: 3, createdAt: created, hasPasscode: false };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const messages = () => fs.readFileSync(logFile, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));

async function waitUntil(predicate, timeout = 3000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await wait(25);
  }
  throw new Error("Condition did not become true before timeout");
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

let notifications;
let child;
let baseUrl;
let otherChild;
let otherUrl;
const owner = "private-host-" + randomUUID();

async function startServer(channel) {
  const port = await freePort();
  const proc = spawn(process.execPath, ["--import", preload.href, "./dist/index.mjs"], {
    cwd: new URL("../", import.meta.url),
    env: {
      ...process.env,
      NODE_ENV: "test",
      PORT: String(port),
      LOG_LEVEL: "silent",
      FEATURE_REQUEST_SLACK_CHANNEL_ID: channel,
      TEST_SLACK_LOG: logFile,
      TEST_SLACK_MODE: modeFile,
      REPLIT_CONNECTORS_HOSTNAME: "https://slack-mock.invalid",
      REPLIT_CLI: "/nonexistent-replit-for-test",
      REPL_IDENTITY: "test-only-identity",
      WEB_REPL_RENEWAL: "",
    },
    stdio: "ignore",
  });
  const url = "http://127.0.0.1:" + port;
  try {
    await waitUntil(async () => {
      try {
        const response = await fetch(url + "/api/healthz");
        return response.ok && (await response.json()).status === "ok";
      } catch {
        return false;
      }
    });
  } catch (error) {
    proc.kill();
    throw error;
  }
  return { proc, url };
}

before(async () => {
  notifications = await import("../dist/poll-created-notifications.mjs");
  ({ proc: child, url: baseUrl } = await startServer("C_TEST_CHANNEL"));
});

after(async () => {
  fs.writeFileSync(modeFile, "ok");
  for (const proc of [child, otherChild]) {
    if (proc && proc.exitCode === null) {
      const exited = new Promise((resolve) => proc.once("exit", resolve));
      proc.kill();
      await exited;
    }
  }
  execFileSync("psql", ["-v", "ON_ERROR_STOP=1", "-c",
    "DELETE FROM polls WHERE owner_user_id LIKE '" + owner + "%'"], { stdio: "ignore" });
  fs.rmSync(dir, { recursive: true, force: true });
});

test("作成通知はイベント名・候補日数・日本時間の作成日時を含む", () => {
  assert.equal(buildPollCreatedMessage(input), [
    "HI-DO-RIで新しい出欠表が作られました",
    "イベント名：新年会",
    "候補日：3件",
    "作成日時：2027年1月1日 00:05（JST）",
  ].join("\n"));
});

test("主催者・参加者・合言葉・URLなどの非公開情報を通知しない", () => {
  const privateData = {
    ownerUserId: "private-owner-id",
    hostName: "非公開の主催者",
    hostEmail: "private-host@example.com",
    participants: [{ name: "非公開の参加者" }],
    responses: [{ name: "非公開の回答者", comment: "非公開コメント" }],
    note: "非公開の詳細文",
    passcode: "secret-passcode",
    passcodeHash: "secret-passcode-hash",
    shareId: "privateShare",
    adminKey: "private-admin-key",
    shareUrl: "https://example.com/p/privateShare",
    manageUrl: "https://example.com/p/privateShare/edit",
  };
  for (const hasPasscode of [false, true]) {
    const text = buildPollCreatedMessage({ ...input, ...privateData, hasPasscode });
    const lines = text.split("\n");
    assert.equal(lines.length, hasPasscode ? 5 : 4);
    if (hasPasscode) assert.equal(lines[4], "合言葉あり");
    else assert.equal(text.includes("合言葉"), false);
    for (const secret of [
      "private-owner-id", "非公開の主催者", "private-host@example.com",
      "非公開の参加者", "非公開の回答者", "非公開コメント", "非公開の詳細文",
      "secret-passcode", "secret-passcode-hash", "privateShare",
      "private-admin-key", "https://",
    ]) {
      assert.equal(text.includes(secret), false, secret);
    }
  }
});

test("hd-verifyを含む出欠表には[テスト]を付ける", () => {
  assert.equal(
    buildPollCreatedMessage({ ...input, title: "確認用 hd-verify-link" }).split("\n")[0],
    "[テスト] HI-DO-RIで新しい出欠表が作られました",
  );
  assert.equal(buildPollCreatedMessage(input).startsWith("[テスト]"), false);
});

test("タイトルによるSlackのメンションやリンク挿入を防ぐ", () => {
  const text = buildPollCreatedMessage({ ...input, title: "<!channel> A&B\n追加行" });
  assert.equal(text.split("\n")[1], "イベント名：&lt;!channel&gt; A&amp;B 追加行");
});

async function withChannel(channel, fn) {
  const previous = process.env.FEATURE_REQUEST_SLACK_CHANNEL_ID;
  if (channel === undefined) delete process.env.FEATURE_REQUEST_SLACK_CHANNEL_ID;
  else process.env.FEATURE_REQUEST_SLACK_CHANNEL_ID = channel;
  try {
    await fn();
  } finally {
    if (previous === undefined) delete process.env.FEATURE_REQUEST_SLACK_CHANNEL_ID;
    else process.env.FEATURE_REQUEST_SLACK_CHANNEL_ID = previous;
  }
}

test("既存の機能リクエストと同じチャンネルへ送信する", async () => {
  await withChannel("C_TEST_CHANNEL", async () => {
    const sent = [];
    await notifications.sendPollCreatedNotification(input, {
      sendSlackMessage: async (message) => { sent.push(message); },
    });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].channel, "C_TEST_CHANNEL");
    assert.equal(sent[0].text, buildPollCreatedMessage(input));
  });
});

test("チャンネル未設定・送信失敗・タイムアウトでも例外にしない", async () => {
  await withChannel(undefined, async () => {
    let calls = 0;
    await notifications.sendPollCreatedNotification(input, {
      sendSlackMessage: async () => { calls++; },
    });
    assert.equal(calls, 0);
  });
  await withChannel("C_TEST_CHANNEL", async () => {
    await assert.doesNotReject(notifications.sendPollCreatedNotification(input, {
      sendSlackMessage: async () => { throw new Error("simulated failure"); },
    }));
    await assert.doesNotReject(notifications.sendPollCreatedNotification(input, {
      sendSlackMessage: () => { throw new Error("synchronous failure"); },
    }));
    await assert.doesNotReject(notifications.sendPollCreatedNotification(input, {
      sendSlackMessage: () => new Promise(() => {}),
      timeoutMs: 20,
    }));
  });
});

async function create(body, url = baseUrl, user = owner + "-" + randomUUID()) {
  return fetch(url + "/api/polls", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(user ? { "X-Test-User-Id": user } : {}),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(3000),
  });
}

test("新規作成が成功したときだけ通知し、作成失敗時は通知しない", async () => {
  const initial = messages().length;
  const body = { title: "hd-verify 統合テスト", note: "private-note", candidates: ["2027年1月10日", "2027年1月11日"] };
  assert.equal((await create(body, baseUrl, null)).status, 401);
  assert.equal((await create({ ...body, title: "" })).status, 400);

  const response = await create(body);
  assert.equal(response.status, 201);
  const poll = await response.json();
  await waitUntil(() => messages().length === initial + 1);
  const sent = messages()[initial];
  assert.equal(sent.connector, "slack");
  assert.equal(sent.path, "/api/v2/proxy/chat.postMessage");
  assert.equal(sent.message.channel, "C_TEST_CHANNEL");
  assert.equal(sent.message.text, buildPollCreatedMessage({
    title: body.title,
    candidateCount: 2,
    createdAt: new Date(poll.createdAt),
    hasPasscode: false,
  }));
  for (const secret of [poll.shareId, poll.adminKey, owner, body.note]) {
    assert.equal(JSON.stringify(sent.message).includes(secret), false);
  }
});

test("Slackが応答しなくても、失敗しても、出欠表を作成できる", async () => {
  fs.writeFileSync(modeFile, "hang");
  const initial = messages().length;
  try {
    const response = await create({ title: "hd-verify 遅延", candidates: ["2027年1月10日"] });
    assert.equal(response.status, 201);
    await waitUntil(() => messages().length === initial + 1);
    assert.equal(fs.readFileSync(modeFile, "utf8"), "hang");
  } finally {
    fs.writeFileSync(modeFile, "fail");
  }
  const response = await create({ title: "hd-verify 失敗", candidates: ["2027年1月10日"] });
  assert.equal(response.status, 201);
  const poll = await response.json();
  await waitUntil(() => messages().some((m) => m.message.text.includes("hd-verify 失敗")));
  assert.equal((await fetch(baseUrl + "/api/polls/" + poll.shareId)).status, 200);
  fs.writeFileSync(modeFile, "ok");
});

test("通知先が未設定でも出欠表を作成できる", async () => {
  ({ proc: otherChild, url: otherUrl } = await startServer(""));
  const initial = messages().length;
  const response = await create({ title: "hd-verify 未設定", candidates: ["2027年1月10日"] }, otherUrl);
  assert.equal(response.status, 201);
  await wait(100);
  assert.equal(messages().length, initial);
});
