import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import net from "node:net";

let baseUrl;
const createdShareIds = [];
let serverProcess;

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function waitForServer() {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const response = await fetch(`${baseUrl}/api/healthz`);
      if (response.ok && (await response.json()).status === "ok") return;
    } catch {
      // The server may still be starting.
    }
    await wait(50);
  }

  throw new Error("API server did not become ready");
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      if (!address || typeof address === "string") {
        probe.close();
        reject(new Error("Could not determine a free port"));
        return;
      }
      const port = address.port;
      probe.close((error) => {
        if (error) reject(error);
        else resolve(port);
      });
    });
  });
}

before(async () => {
  const port = await findFreePort();
  baseUrl = `http://127.0.0.1:${port}`;

  // Run the bundled server (pnpm test builds it first), like the other API tests.
  serverProcess = spawn(process.execPath, ["--enable-source-maps", "./dist/index.mjs"], {
    cwd: new URL("../", import.meta.url),
    stdio: "ignore",
    env: {
      ...process.env,
      NODE_ENV: "test",
      FEATURE_REQUEST_SLACK_CHANNEL_ID: "",
      PORT: String(port),
      PASSCODE_COOKIE_SECRET: "test-secret-for-passcode-testing-only",
    },
  });

  await waitForServer();
});

after(async () => {
  // (No cleanup endpoint exists; test polls are left in the test database like the other API tests.)

  if (serverProcess) {
    serverProcess.kill("SIGTERM");
    await new Promise((resolve) => setTimeout(resolve, 500));
    if (!serverProcess.killed) {
      serverProcess.kill("SIGKILL");
    }
  }
});

async function createPoll(title, userId = randomUUID()) {
  const response = await fetch(`${baseUrl}/api/polls`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Test-User-Id": userId,
    },
    body: JSON.stringify({
      title,
      note: "Test note",
      candidates: ["2026-12-15 10:00", "2026-12-16 14:00"],
    }),
  });

  const text = await response.text();
  assert.equal(response.status, 201, `Poll creation failed: ${text}`);
  const poll = JSON.parse(text);
  createdShareIds.push(poll.shareId);
  return { shareId: poll.shareId, userId, adminKey: poll.adminKey, candidateId: poll.candidates[0].id };
}

test("Passcode setting requires owner authentication", async () => {
  const { shareId, userId } = await createPoll("Passcode auth test");

  const noAuthResponse = await fetch(`${baseUrl}/api/polls/${shareId}/passcode`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ passcode: "test1234" }),
  });
  assert.equal(noAuthResponse.status, 401);

  const wrongUserResponse = await fetch(`${baseUrl}/api/polls/${shareId}/passcode`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      "X-Test-User-Id": randomUUID(),
    },
    body: JSON.stringify({ passcode: "test1234" }),
  });
  assert.equal(wrongUserResponse.status, 403);

  const correctResponse = await fetch(`${baseUrl}/api/polls/${shareId}/passcode`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      "X-Test-User-Id": userId,
    },
    body: JSON.stringify({ passcode: "test1234" }),
  });
  assert.equal(correctResponse.status, 200);
});

test("Passcode length validation", async () => {
  const { shareId, userId } = await createPoll("Passcode length test");

  const tooShortResponse = await fetch(`${baseUrl}/api/polls/${shareId}/passcode`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      "X-Test-User-Id": userId,
    },
    body: JSON.stringify({ passcode: "abc" }),
  });
  assert.equal(tooShortResponse.status, 400);

  const tooLongResponse = await fetch(`${baseUrl}/api/polls/${shareId}/passcode`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      "X-Test-User-Id": userId,
    },
    body: JSON.stringify({ passcode: "a".repeat(33) }),
  });
  assert.equal(tooLongResponse.status, 400);

  const validResponse = await fetch(`${baseUrl}/api/polls/${shareId}/passcode`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      "X-Test-User-Id": userId,
    },
    body: JSON.stringify({ passcode: "abcd" }),
  });
  assert.equal(validResponse.status, 200);
});

test("Protected poll returns 401 without valid passcode", async () => {
  const { shareId, userId } = await createPoll("Protected poll test");

  await fetch(`${baseUrl}/api/polls/${shareId}/passcode`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      "X-Test-User-Id": userId,
    },
    body: JSON.stringify({ passcode: "secret123" }),
  });

  const noCookieResponse = await fetch(`${baseUrl}/api/polls/${shareId}`);
  assert.equal(noCookieResponse.status, 401);
  
  const body = await noCookieResponse.json();
  assert.equal(body.code, "PASSCODE_REQUIRED");
  assert.ok(!body.title, "Title should not be in 401 response");
  assert.ok(!body.note, "Note should not be in 401 response");
  assert.ok(!body.candidates, "Candidates should not be in 401 response");
});

test("Owner can access protected poll without passcode", async () => {
  const { shareId, userId } = await createPoll("Owner access test");

  await fetch(`${baseUrl}/api/polls/${shareId}/passcode`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      "X-Test-User-Id": userId,
    },
    body: JSON.stringify({ passcode: "secret123" }),
  });

  const ownerResponse = await fetch(`${baseUrl}/api/polls/${shareId}`, {
    headers: { "X-Test-User-Id": userId },
  });
  assert.equal(ownerResponse.status, 200);
  
  const poll = await ownerResponse.json();
  assert.ok(poll.title, "Owner should see the title");
  assert.ok(poll.canManage, "Owner should have canManage");
});

test("Correct passcode verification returns cookie", async () => {
  const { shareId, userId } = await createPoll("Passcode verification test");

  await fetch(`${baseUrl}/api/polls/${shareId}/passcode`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      "X-Test-User-Id": userId,
    },
    body: JSON.stringify({ passcode: "secret123" }),
  });

  const verifyResponse = await fetch(`${baseUrl}/api/polls/${shareId}/passcode/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ passcode: "secret123" }),
  });
  assert.equal(verifyResponse.status, 200);

  const setCookie = verifyResponse.headers.get("set-cookie");
  assert.ok(setCookie, "Should set cookie on successful verification");
  assert.ok(setCookie.includes(`hidori_pc_${shareId}`), "Cookie name should match poll");
  assert.ok(setCookie.includes("HttpOnly"), "Cookie should be HttpOnly");

  const pollResponse = await fetch(`${baseUrl}/api/polls/${shareId}`, {
    headers: { Cookie: setCookie.split(";")[0] },
  });
  assert.equal(pollResponse.status, 200);
  
  const poll = await pollResponse.json();
  assert.ok(poll.title, "Should access poll with valid cookie");
});

test("Incorrect passcode returns error", async () => {
  const { shareId, userId } = await createPoll("Wrong passcode test");

  await fetch(`${baseUrl}/api/polls/${shareId}/passcode`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      "X-Test-User-Id": userId,
    },
    body: JSON.stringify({ passcode: "correct123" }),
  });

  const verifyResponse = await fetch(`${baseUrl}/api/polls/${shareId}/passcode/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ passcode: "wrong123" }),
  });
  assert.equal(verifyResponse.status, 401);
  
  const body = await verifyResponse.json();
  assert.ok(body.error.includes("違います"), "Should indicate wrong passcode");
});

test("Changing passcode invalidates old cookies", async () => {
  const { shareId, userId } = await createPoll("Passcode change test");

  await fetch(`${baseUrl}/api/polls/${shareId}/passcode`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      "X-Test-User-Id": userId,
    },
    body: JSON.stringify({ passcode: "first123" }),
  });

  const firstVerify = await fetch(`${baseUrl}/api/polls/${shareId}/passcode/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ passcode: "first123" }),
  });
  const firstCookie = firstVerify.headers.get("set-cookie").split(";")[0];

  await fetch(`${baseUrl}/api/polls/${shareId}/passcode`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      "X-Test-User-Id": userId,
    },
    body: JSON.stringify({ passcode: "second123" }),
  });

  const oldCookieResponse = await fetch(`${baseUrl}/api/polls/${shareId}`, {
    headers: { Cookie: firstCookie },
  });
  assert.equal(oldCookieResponse.status, 401, "Old cookie should be invalid");

  const newVerify = await fetch(`${baseUrl}/api/polls/${shareId}/passcode/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ passcode: "second123" }),
  });
  const newCookie = newVerify.headers.get("set-cookie").split(";")[0];

  const newCookieResponse = await fetch(`${baseUrl}/api/polls/${shareId}`, {
    headers: { Cookie: newCookie },
  });
  assert.equal(newCookieResponse.status, 200, "New cookie should work");
});

test("Rate limiting on passcode verification", async () => {
  const { shareId, userId } = await createPoll("Rate limit test");

  await fetch(`${baseUrl}/api/polls/${shareId}/passcode`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      "X-Test-User-Id": userId,
    },
    body: JSON.stringify({ passcode: "correct123" }),
  });

  for (let i = 0; i < 10; i++) {
    const response = await fetch(`${baseUrl}/api/polls/${shareId}/passcode/verify`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-For": "192.0.2.1",
      },
      body: JSON.stringify({ passcode: `wrong${i}` }),
    });
    assert.equal(response.status, 401, `Attempt ${i + 1} should fail with 401`);
  }

  const rateLimitedResponse = await fetch(`${baseUrl}/api/polls/${shareId}/passcode/verify`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Forwarded-For": "192.0.2.1",
    },
    body: JSON.stringify({ passcode: "wrong11" }),
  });
  assert.equal(rateLimitedResponse.status, 429, "11th failed attempt should be rate limited");
});

test("Removing passcode invalidates old cookies", async () => {
  const { shareId, userId } = await createPoll("Remove passcode test");

  await fetch(`${baseUrl}/api/polls/${shareId}/passcode`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      "X-Test-User-Id": userId,
    },
    body: JSON.stringify({ passcode: "temp123" }),
  });

  const verifyResponse = await fetch(`${baseUrl}/api/polls/${shareId}/passcode/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ passcode: "temp123" }),
  });
  const cookie = verifyResponse.headers.get("set-cookie").split(";")[0];

  await fetch(`${baseUrl}/api/polls/${shareId}/passcode`, {
    method: "DELETE",
    headers: { "X-Test-User-Id": userId },
  });

  const oldCookieResponse = await fetch(`${baseUrl}/api/polls/${shareId}`, {
    headers: { Cookie: cookie },
  });
  assert.equal(oldCookieResponse.status, 200, "Should access after removal");

  const noCookieResponse = await fetch(`${baseUrl}/api/polls/${shareId}`);
  assert.equal(noCookieResponse.status, 200, "Should access without cookie after removal");
});

test("Poll without passcode works as before", async () => {
  const { shareId } = await createPoll("No passcode test");

  const response = await fetch(`${baseUrl}/api/polls/${shareId}`);
  assert.equal(response.status, 200);
  
  const poll = await response.json();
  assert.ok(poll.title, "Should access poll without passcode");
  assert.ok(!poll.hasPasscode, "hasPasscode should be false or undefined");
});

test("Protected poll banner requires passcode", async () => {
  const { shareId, userId } = await createPoll("Protected banner test");

  await fetch(`${baseUrl}/api/polls/${shareId}/passcode`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      "X-Test-User-Id": userId,
    },
    body: JSON.stringify({ passcode: "banner123" }),
  });

  const noCookieResponse = await fetch(`${baseUrl}/api/polls/${shareId}/banner`);
  assert.equal(noCookieResponse.status, 401);
});

test("Protected poll response submission requires passcode", async () => {
  const { shareId, userId } = await createPoll("Protected response test");

  await fetch(`${baseUrl}/api/polls/${shareId}/passcode`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      "X-Test-User-Id": userId,
    },
    body: JSON.stringify({ passcode: "response123" }),
  });

  const noCookieResponse = await fetch(`${baseUrl}/api/polls/${shareId}/responses`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Test User",
      answers: ["yes", "no"],
      comment: "Test comment",
    }),
  });
  assert.equal(noCookieResponse.status, 401);

  const verifyResponse = await fetch(`${baseUrl}/api/polls/${shareId}/passcode/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ passcode: "response123" }),
  });
  const cookie = verifyResponse.headers.get("set-cookie").split(";")[0];

  const withCookieResponse = await fetch(`${baseUrl}/api/polls/${shareId}/responses`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: cookie,
    },
    body: JSON.stringify({
      name: "Test User",
      answers: ["yes", "no"],
      comment: "Test comment",
    }),
  });
  assert.equal(withCookieResponse.status, 201);
});

async function setPasscode(shareId, userId, passcode) {
  const response = await fetch(`${baseUrl}/api/polls/${shareId}/passcode`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", "X-Test-User-Id": userId },
    body: JSON.stringify({ passcode }),
  });
  assert.equal(response.status, 200);
}

async function verify(shareId, passcode, forwardedFor) {
  return fetch(`${baseUrl}/api/polls/${shareId}/passcode/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": forwardedFor },
    body: JSON.stringify({ passcode }),
  });
}

test("Owner response carries hasPasscode and hasOwner", async () => {
  const { shareId, userId } = await createPoll("Flags test");
  const before = await (await fetch(`${baseUrl}/api/polls/${shareId}`, { headers: { "X-Test-User-Id": userId } })).json();
  assert.equal(before.hasPasscode, false);
  assert.equal(before.hasOwner, true);
  assert.equal(before.canManage, true);

  await setPasscode(shareId, userId, "flags1234");
  const after = await (await fetch(`${baseUrl}/api/polls/${shareId}`, { headers: { "X-Test-User-Id": userId } })).json();
  assert.equal(after.hasPasscode, true);
});

test("401 for a protected poll is not indexed and not cached", async () => {
  const { shareId, userId } = await createPoll("401 headers test");
  await setPasscode(shareId, userId, "headers123");

  const getResponse = await fetch(`${baseUrl}/api/polls/${shareId}`);
  assert.equal(getResponse.status, 401);
  assert.equal(getResponse.headers.get("x-robots-tag"), "noindex");
  assert.equal(getResponse.headers.get("cache-control"), "private, no-store");
  assert.equal((await getResponse.json()).code, "PASSCODE_REQUIRED");

  const bannerResponse = await fetch(`${baseUrl}/api/polls/${shareId}/banner`);
  assert.equal(bannerResponse.status, 401);
  assert.equal(bannerResponse.headers.get("x-robots-tag"), "noindex");
  assert.equal(bannerResponse.headers.get("cache-control"), "private, no-store");
});

test("Admin key alone cannot confirm or read a protected poll; owner login and cookie can", async () => {
  const { shareId, userId, adminKey, candidateId } = await createPoll("Confirmation access test");
  assert.ok(adminKey, "creation returns an admin key");
  await setPasscode(shareId, userId, "confirm123");

  const adminKeyOnly = await fetch(`${baseUrl}/api/polls/${shareId}/confirmation`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Key": adminKey },
    body: JSON.stringify({ candidateId }),
  });
  assert.equal(adminKeyOnly.status, 401);
  const leaked = await adminKeyOnly.text();
  assert.ok(!leaked.includes("Confirmation access test"), "must not return the title");
  assert.equal(adminKeyOnly.headers.get("cache-control"), "private, no-store");

  const queryAdmin = await fetch(`${baseUrl}/api/polls/${shareId}?admin=${encodeURIComponent(adminKey)}`, {
    headers: { "X-Admin-Key": adminKey },
  });
  assert.equal(queryAdmin.status, 401);

  const stillOpen = await (await fetch(`${baseUrl}/api/polls/${shareId}`, { headers: { "X-Test-User-Id": userId } })).json();
  assert.equal(stillOpen.confirmedCandidateId, null);

  const verifyResponse = await verify(shareId, "confirm123", "198.51.100.10");
  const cookie = verifyResponse.headers.get("set-cookie").split(";")[0];
  const withBoth = await fetch(`${baseUrl}/api/polls/${shareId}/confirmation`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Key": adminKey, Cookie: cookie },
    body: JSON.stringify({ candidateId }),
  });
  assert.equal(withBoth.status, 200);
  assert.equal(withBoth.headers.get("x-robots-tag"), "noindex");
  assert.equal((await withBoth.json()).confirmedCandidateId, candidateId);

  const second = await createPoll("Confirmation by owner login");
  await setPasscode(second.shareId, second.userId, "confirm456");
  const ownerConfirm = await fetch(`${baseUrl}/api/polls/${second.shareId}/confirmation`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Test-User-Id": second.userId },
    body: JSON.stringify({ candidateId: second.candidateId }),
  });
  assert.equal(ownerConfirm.status, 200);
});

test("Rate limit ignores client-supplied X-Forwarded-For entries", async () => {
  const { shareId, userId } = await createPoll("XFF spoof test");
  await setPasscode(shareId, userId, "spoof1234");

  // The proxy appends the real client address as the LAST entry; the left part is attacker-controlled.
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const response = await verify(shareId, "wrong-pass", `10.0.0.${attempt}, 198.51.100.20`);
    assert.equal(response.status, 401);
  }
  const limited = await verify(shareId, "wrong-pass", "10.9.9.9, 198.51.100.20");
  assert.equal(limited.status, 429);
  const limitedCorrect = await verify(shareId, "spoof1234", "10.8.8.8, 198.51.100.20");
  assert.equal(limitedCorrect.status, 429);

  const otherClient = await verify(shareId, "spoof1234", "10.0.0.1, 198.51.100.21");
  assert.equal(otherClient.status, 200);
});

test("Per-poll failure cap blocks every client after 50 failures", async () => {
  const { shareId, userId } = await createPoll("Per-poll cap test");
  await setPasscode(shareId, userId, "pollcap123");

  for (let client = 0; client < 5; client += 1) {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const response = await verify(shareId, "wrong-pass", `203.0.113.${client}`);
      assert.equal(response.status, 401);
    }
  }
  const freshClient = await verify(shareId, "pollcap123", "203.0.113.200");
  assert.equal(freshClient.status, 429);

  const owner = await fetch(`${baseUrl}/api/polls/${shareId}`, { headers: { "X-Test-User-Id": userId } });
  assert.equal(owner.status, 200, "the owner is never locked out");
});

test("Without PASSCODE_COOKIE_SECRET the server starts, polls work and passcode calls return JSON 503", async () => {
  const port = await findFreePort();
  const noSecretUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["--enable-source-maps", "./dist/index.mjs"], {
    cwd: new URL("../", import.meta.url),
    stdio: "ignore",
    env: { ...process.env, NODE_ENV: "test", FEATURE_REQUEST_SLACK_CHANNEL_ID: "", PORT: String(port), PASSCODE_COOKIE_SECRET: "" },
  });
  try {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      try {
        const health = await fetch(`${noSecretUrl}/api/healthz`);
        if (health.ok) break;
      } catch {
        // still starting
      }
      await wait(100);
    }

    const userId = randomUUID();
    const created = await fetch(`${noSecretUrl}/api/polls`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Test-User-Id": userId },
      body: JSON.stringify({ title: "No secret test", note: "", candidates: ["2026-12-15 10:00"] }),
    });
    assert.equal(created.status, 201);
    const { shareId } = await created.json();

    const open = await fetch(`${noSecretUrl}/api/polls/${shareId}`);
    assert.equal(open.status, 200);

    const verifyResponse = await fetch(`${noSecretUrl}/api/polls/${shareId}/passcode/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ passcode: "anything1" }),
    });
    assert.equal(verifyResponse.status, 503);
    assert.match(verifyResponse.headers.get("content-type") ?? "", /application\/json/);
    assert.equal((await verifyResponse.json()).code, "PASSCODE_UNAVAILABLE");

    const setResponse = await fetch(`${noSecretUrl}/api/polls/${shareId}/passcode`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", "X-Test-User-Id": userId },
      body: JSON.stringify({ passcode: "anything1" }),
    });
    assert.equal(setResponse.status, 503);
    assert.match(setResponse.headers.get("content-type") ?? "", /application\/json/);
  } finally {
    child.kill("SIGTERM");
  }
});
