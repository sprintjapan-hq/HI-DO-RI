import { describe, it, before, after } from "node:test";
import assert from "node:assert";
import { execFileSync } from "node:child_process";

const BASE_URL = process.env.TEST_BASE_URL || "http://localhost:5000";
const TEST_USER_ID = "test-user-csv";
const ANOTHER_USER_ID = "another-user-csv";

const createdShareIds = [];

describe("Poll Responses CSV Download", () => {
  let openPollShareId;
  let closedPollShareId;
  let closedPollCandidateId;
  let closedUnconfirmedPollShareId;
  let multiCandidatePollShareId;

  before(async () => {
    // Create open poll
    const openRes = await fetch(`${BASE_URL}/api/polls`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Test-User-Id": TEST_USER_ID,
      },
      body: JSON.stringify({
        title: "Open Poll for CSV",
        note: "",
        candidates: ["2026/12/10 10:00"],
      }),
    });
    const openPoll = await openRes.json();
    openPollShareId = openPoll.shareId;
    createdShareIds.push(openPoll.shareId);

    // Create closed/confirmed poll with response
    const closedRes = await fetch(`${BASE_URL}/api/polls`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Test-User-Id": TEST_USER_ID,
      },
      body: JSON.stringify({
        title: "Closed Poll for CSV",
        note: "",
        candidates: ["2026/12/15 10:00"],
      }),
    });
    const closedPoll = await closedRes.json();
    closedPollShareId = closedPoll.shareId;
    closedPollCandidateId = closedPoll.candidates[0].id;
    createdShareIds.push(closedPoll.shareId);

    // Add response
    await fetch(`${BASE_URL}/api/polls/${closedPollShareId}/responses`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "山田",
        answers: ["yes"],
        comment: null,
      }),
    });

    // Confirm to close
    await fetch(`${BASE_URL}/api/polls/${closedPollShareId}/confirmation`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Test-User-Id": TEST_USER_ID,
      },
      body: JSON.stringify({
        candidateId: closedPollCandidateId,
      }),
    });

    // Create poll closed by deadline (not confirmed).
    // Create it without a deadline so responses can be added, then move the
    // deadline into the past via the DB (same approach as other tests).
    const unconfirmedRes = await fetch(`${BASE_URL}/api/polls`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Test-User-Id": TEST_USER_ID,
      },
      body: JSON.stringify({
        title: "Deadline Closed Poll for CSV",
        note: "",
        candidates: ["2026/12/20 10:00", "2026/12/21 14:00"],
      }),
    });
    const unconfirmedPoll = await unconfirmedRes.json();
    closedUnconfirmedPollShareId = unconfirmedPoll.shareId;
    createdShareIds.push(unconfirmedPoll.shareId);

    // Add response to unconfirmed poll
    await fetch(`${BASE_URL}/api/polls/${closedUnconfirmedPollShareId}/responses`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "佐藤",
        answers: ["maybe", "no"],
        comment: "コメントです",
      }),
    });

    // Close the unconfirmed poll by moving its deadline into the past
    execFileSync(
      "psql",
      [
        "-v",
        "ON_ERROR_STOP=1",
        "-c",
        `UPDATE polls SET deadline = now() - interval '1 hour' WHERE share_id = '${closedUnconfirmedPollShareId.replaceAll("'", "''")}'`,
      ],
      { stdio: "ignore" },
    );

    // Create multi-candidate confirmed poll
    const multiRes = await fetch(`${BASE_URL}/api/polls`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Test-User-Id": TEST_USER_ID,
      },
      body: JSON.stringify({
        title: "Multi Candidate Poll for CSV",
        note: "",
        candidates: ["2026/12/25 10:00", "2026/12/26 14:00", "2026/12/27 18:00"],
      }),
    });
    const multiPoll = await multiRes.json();
    multiCandidatePollShareId = multiPoll.shareId;
    createdShareIds.push(multiPoll.shareId);

    // Add responses with various patterns
    await fetch(`${BASE_URL}/api/polls/${multiCandidatePollShareId}/responses`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "田中",
        answers: ["yes", "maybe", "no"],
        comment: "改行\nあり,カンマあり\"クォートあり",
      }),
    });

    await fetch(`${BASE_URL}/api/polls/${multiCandidatePollShareId}/responses`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "=数式",
        answers: ["yes", "yes", "yes"],
        comment: null,
      }),
    });

    // Confirm to close
    await fetch(`${BASE_URL}/api/polls/${multiCandidatePollShareId}/confirmation`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Test-User-Id": TEST_USER_ID,
      },
      body: JSON.stringify({
        candidateId: multiPoll.candidates[1].id,
      }),
    });
  });

  after(() => {
    if (createdShareIds.length === 0) return;

    const values = createdShareIds
      .map((shareId) => `'${shareId.replaceAll("'", "''")}'`)
      .join(", ");

    try {
      execFileSync(
        "psql",
        ["-v", "ON_ERROR_STOP=1", "-c", `DELETE FROM polls WHERE share_id IN (${values})`],
        { stdio: "ignore" },
      );
    } catch (err) {
      // Ignore cleanup errors
    }
  });

  it("should return 401 without authentication", async () => {
    const res = await fetch(`${BASE_URL}/api/polls/${closedPollShareId}/responses.csv`);
    assert.strictEqual(res.status, 401);
    const json = await res.json();
    assert.strictEqual(json.error, "CSVのダウンロードには主催者ログインが必要です。");
  });

  it("should return 403 for non-owner", async () => {
    const res = await fetch(`${BASE_URL}/api/polls/${closedPollShareId}/responses.csv`, {
      headers: { "X-Test-User-Id": ANOTHER_USER_ID },
    });
    assert.strictEqual(res.status, 403);
    const json = await res.json();
    assert.strictEqual(json.error, "この出欠表の回答をダウンロードする権限がありません。");
  });

  it("should return 404 for non-existent poll", async () => {
    const res = await fetch(`${BASE_URL}/api/polls/nonexistent/responses.csv`, {
      headers: { "X-Test-User-Id": TEST_USER_ID },
    });
    assert.strictEqual(res.status, 404);
    const json = await res.json();
    assert.strictEqual(json.error, "イベントが見つかりません。");
  });

  it("should return 409 for open poll", async () => {
    const res = await fetch(`${BASE_URL}/api/polls/${openPollShareId}/responses.csv`, {
      headers: { "X-Test-User-Id": TEST_USER_ID },
    });
    assert.strictEqual(res.status, 409);
    const json = await res.json();
    assert.strictEqual(json.error, "締め切ったあとにダウンロードできます。");
  });

  it("should return 200 with CSV for closed poll (single candidate)", async () => {
    const res = await fetch(`${BASE_URL}/api/polls/${closedPollShareId}/responses.csv`, {
      headers: { "X-Test-User-Id": TEST_USER_ID },
    });
    assert.strictEqual(res.status, 200);
    assert.strictEqual(res.headers.get("content-type"), "text/csv; charset=utf-8");

    // res.text() strips a leading BOM (UTF-8 decode), so check the raw bytes
    const bytes = Buffer.from(await res.arrayBuffer());
    assert.ok(
      bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf,
      "Should start with BOM",
    );
    const text = bytes.toString("utf8");

    const lines = text.slice(1).split("\r\n");
    assert.strictEqual(lines[0], "名前,参加可否,コメント,回答日時");
    assert.ok(lines[1].startsWith("山田,○,"));
  });

  it("should return CSV with all candidate columns for deadline-closed unconfirmed poll", async () => {
    const res = await fetch(`${BASE_URL}/api/polls/${closedUnconfirmedPollShareId}/responses.csv`, {
      headers: { "X-Test-User-Id": TEST_USER_ID },
    });
    assert.strictEqual(res.status, 200);

    const text = await res.text();
    const lines = text.slice(1).split("\r\n");

    // Should have columns for both candidates
    assert.ok(lines[0].includes("2026/12/20 10:00"));
    assert.ok(lines[0].includes("2026/12/21 14:00"));
    assert.ok(lines[1].startsWith("佐藤,△,×,"));
  });

  it("should mark confirmed candidate in multi-candidate CSV", async () => {
    const res = await fetch(`${BASE_URL}/api/polls/${multiCandidatePollShareId}/responses.csv`, {
      headers: { "X-Test-User-Id": TEST_USER_ID },
    });
    assert.strictEqual(res.status, 200);

    const text = await res.text();
    const lines = text.slice(1).split("\r\n");

    // Second candidate should be marked as confirmed
    assert.ok(lines[0].includes("2026/12/26 14:00（確定）"));
  });

  it("should properly escape CSV special characters", async () => {
    const res = await fetch(`${BASE_URL}/api/polls/${multiCandidatePollShareId}/responses.csv`, {
      headers: { "X-Test-User-Id": TEST_USER_ID },
    });
    assert.strictEqual(res.status, 200);

    const text = await res.text();
    const lines = text.slice(1).split("\r\n");

    // Check田中's row with special characters
    const tanakaNRow = lines.find((line) => line.startsWith("田中"));
    assert.ok(tanakaNRow);
    // Should be properly quoted
    assert.ok(tanakaNRow.includes('"改行\nあり,カンマあり""クォートあり"'));
  });

  it("should prevent formula injection", async () => {
    const res = await fetch(`${BASE_URL}/api/polls/${multiCandidatePollShareId}/responses.csv`, {
      headers: { "X-Test-User-Id": TEST_USER_ID },
    });
    assert.strictEqual(res.status, 200);

    const text = await res.text();
    const lines = text.slice(1).split("\r\n");

    // Name starting with = should be prefixed with '
    const formulaRow = lines.find((line) => line.startsWith("'="));
    assert.ok(formulaRow, "Formula injection prevention should add ' prefix");
  });

  it("should use JST timezone for datetime", async () => {
    const res = await fetch(`${BASE_URL}/api/polls/${closedPollShareId}/responses.csv`, {
      headers: { "X-Test-User-Id": TEST_USER_ID },
    });
    assert.strictEqual(res.status, 200);

    const text = await res.text();
    const lines = text.slice(1).split("\r\n");

    // Check format YYYY/MM/DD HH:mm
    const dateTimeMatch = lines[1].match(/\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}$/);
    assert.ok(dateTimeMatch, "Should have JST datetime in correct format");
  });

  it("should have proper Content-Disposition header", async () => {
    const res = await fetch(`${BASE_URL}/api/polls/${closedPollShareId}/responses.csv`, {
      headers: { "X-Test-User-Id": TEST_USER_ID },
    });
    assert.strictEqual(res.status, 200);

    const disposition = res.headers.get("content-disposition");
    assert.ok(disposition);
    assert.ok(disposition.startsWith("attachment; filename="));
    assert.ok(disposition.includes(`hidori-responses-${closedPollShareId}-`));
    assert.ok(disposition.endsWith(".csv\""));
  });

  it("should have Cache-Control: private, no-store", async () => {
    const res = await fetch(`${BASE_URL}/api/polls/${closedPollShareId}/responses.csv`, {
      headers: { "X-Test-User-Id": TEST_USER_ID },
    });
    assert.strictEqual(res.status, 200);

    const cacheControl = res.headers.get("cache-control");
    assert.strictEqual(cacheControl, "private, no-store");
  });
});
