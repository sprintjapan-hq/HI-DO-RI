// 実行: node --test test/linkify.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
const { splitLinks } = await import("../src/lib/linkify.ts");

const links = (text) => splitLinks(text).filter((s) => s.type === "link").map((s) => s.value);
const joined = (text) => splitLinks(text).map((s) => s.value).join("");

test("URLの前に全角の住所が空白なしで続いていても https:// からリンクにする", () => {
  const text = "〒153-0053 東京都目黒区五本木１丁目４０−１６https://maps.app.goo.gl/JSq5V6uo2ddQ9Mvr9";
  assert.deepEqual(splitLinks(text), [
    { type: "text", value: "〒153-0053 東京都目黒区五本木１丁目４０−１６" },
    { type: "link", value: "https://maps.app.goo.gl/JSq5V6uo2ddQ9Mvr9", href: "https://maps.app.goo.gl/JSq5V6uo2ddQ9Mvr9" },
  ]);
});

test("URLの後ろに全角文字が空白なしで続いても、そこで切る", () => {
  assert.deepEqual(links("地図https://maps.app.goo.gl/abcです。"), ["https://maps.app.goo.gl/abc"]);
});

test("http:// もリンクにする。大文字の HTTPS:// も対象", () => {
  assert.deepEqual(links("http://example.com と HTTPS://example.org/x"), ["http://example.com", "HTTPS://example.org/x"]);
});

test("javascript: や data: などはリンクにしない", () => {
  assert.deepEqual(links("javascript:alert(1)"), []);
  assert.deepEqual(links("javascript:https://example.com"), ["https://example.com"]);
  assert.deepEqual(links("data:text/html,<script>alert(1)</script>"), []);
  assert.deepEqual(links("ftp://example.com www.example.com example.com"), []);
});

test("href は必ず http(s) で始まる", () => {
  for (const s of splitLinks("a https://a.example/b javascript:alert(1) http://c.example")) {
    if (s.type === "link") assert.match(s.href, /^https?:\/\//i);
  }
});

test("最後の句読点や閉じかっこはリンクに含めない", () => {
  assert.deepEqual(links("こちら https://example.com/a。"), ["https://example.com/a"]);
  assert.deepEqual(links("(https://example.com/a)"), ["https://example.com/a"]);
  assert.deepEqual(links("see https://example.com/a, and https://example.com/b."), ["https://example.com/a", "https://example.com/b"]);
  assert.deepEqual(links("[https://example.com/a]"), ["https://example.com/a"]);
});

test("URL の一部のかっこは残す", () => {
  assert.deepEqual(links("https://ja.wikipedia.org/wiki/Foo_(bar)"), ["https://ja.wikipedia.org/wiki/Foo_(bar)"]);
  assert.deepEqual(links("(https://ja.wikipedia.org/wiki/Foo_(bar))"), ["https://ja.wikipedia.org/wiki/Foo_(bar)"]);
});

test("クエリや # を含む URL", () => {
  assert.deepEqual(links("https://www.google.com/maps?q=35.6,139.7&z=15#top"), ["https://www.google.com/maps?q=35.6,139.7&z=15#top"]);
});

test("改行はそのまま残る（断片をつなぐと元の文に戻る）", () => {
  const text = "会場\n住所 https://example.com/a\n\n集合 10:00";
  assert.equal(joined(text), text);
});

test("ホストのない https:// や HTML らしい文字はそのまま文字", () => {
  assert.deepEqual(links("https:// だけ"), []);
  const text = "<b>太字</b> https://example.com/<x>";
  assert.equal(joined(text), text);
});

test("URLの後ろに絵文字が続いてもリンクに含めない", () => {
  assert.deepEqual(links("https://example.com/a🎉次"), ["https://example.com/a"]);
});
