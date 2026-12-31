// Integration-test preload: intercept Slack and block all non-local HTTP requests.
import fs from "node:fs";

const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  if (url.hostname === "slack-mock.invalid") {
    const message = JSON.parse(init.body);
    fs.appendFileSync(process.env.TEST_SLACK_LOG, JSON.stringify({
      connector: new Headers(init.headers).get("Connector-Name"),
      path: url.pathname,
      message,
    }) + "\n");
    const mode = fs.readFileSync(process.env.TEST_SLACK_MODE, "utf8").trim();
    if (mode === "fail") {
      return new Response(JSON.stringify({ ok: false, error: "simulated_failure" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (mode === "hang") {
      while (fs.readFileSync(process.env.TEST_SLACK_MODE, "utf8").trim() === "hang") {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }
  if (url.hostname === "127.0.0.1" || url.hostname === "localhost") {
    return originalFetch(input, init);
  }
  throw new Error("External requests are disabled in this test");
};
