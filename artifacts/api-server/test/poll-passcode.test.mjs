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

  serverProcess = spawn("node", ["--experimental-strip-types", "src/index.ts"], {
    cwd: new URL("../../", import.meta.url),
    stdio: "inherit",
    env: {
      ...process.env,
      NODE_ENV: "test",
      PORT: String(port),
      PASSCODE_COOKIE_SECRET: "test-secret-for-passcode-testing-only",
    },
  });

  await waitForServer();
});

after(async () => {
  if (createdShareIds.length > 0) {
    await fetch(`${baseUrl}/api/__test__/cleanup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ shareIds: createdShareIds }),
    });
  }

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

  assert.equal(response.status, 201, `Poll creation failed: ${await response.text()}`);
  const poll = await response.json();
  createdShareIds.push(poll.shareId);
  return { shareId: poll.shareId, userId };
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
