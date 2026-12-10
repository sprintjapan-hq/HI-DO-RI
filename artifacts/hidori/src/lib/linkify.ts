export type LinkifySegment =
  | { type: "text"; value: string }
  | { type: "link"; value: string; href: string };

// http:// と https:// だけを対象にする（大文字小文字は区別しない）。
// javascript: などはここに一致しないので、リンクにならない。
const URL_START = /https?:\/\//gi;

// URL の途中に来ない文字：ASCII 以外の文字（全角の住所・日本語・絵文字など）と、
// 空白・制御文字・<>"'`
// これで「１丁目４０−１６https://…」のように直前に全角文字が空白なしで続いていても、https:// から正しく始まる。
function isUrlStopChar(ch: string): boolean {
  const code = ch.charCodeAt(0);
  if (code <= 0x20 || code >= 0x7f) return true;
  return '<>"\'`'.includes(ch);
}

// URL の最後に付いていたらリンクに含めない記号（句読点・閉じかっこなど）。
const TRAILING_PUNCT = new Set([
  ".", ",", ";", ":", "!", "?", ")", "]", "}", "'", '"',
]);

const BRACKET_PAIRS: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

function countChar(text: string, ch: string): number {
  let n = 0;
  for (const c of text) if (c === ch) n++;
  return n;
}

function trimTrailingPunctuation(url: string): string {
  let end = url.length;
  while (end > 0) {
    const last = url[end - 1];
    if (!TRAILING_PUNCT.has(last)) break;
    const open = BRACKET_PAIRS[last];
    if (open) {
      const body = url.slice(0, end);
      // かっこの数が釣り合っていれば URL の一部とみなす（例: Wikipedia の _(disambiguation)）
      if (countChar(body, open) >= countChar(body, last)) break;
    }
    end--;
  }
  return url.slice(0, end);
}

function isSafeHttpUrl(candidate: string): boolean {
  try {
    const parsed = new URL(candidate);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      parsed.hostname.length > 0
    );
  } catch {
    return false;
  }
}

/**
 * 文字列を「ふつうの文字」と「http(s) の URL」に分ける。
 * 返すのは文字列の断片だけで、HTML は組み立てない。
 */
export function splitLinks(text: string): LinkifySegment[] {
  const segments: LinkifySegment[] = [];
  let cursor = 0;
  URL_START.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = URL_START.exec(text)) !== null) {
    const start = match.index;
    let end = start + match[0].length;
    while (end < text.length && !isUrlStopChar(text[end])) end++;
    const url = trimTrailingPunctuation(text.slice(start, end));
    // 次の検索は、この候補の終わりから続ける（URL の中の https:// を二重に拾わない）
    URL_START.lastIndex = Math.max(end, start + match[0].length);

    if (url.length <= match[0].length || !isSafeHttpUrl(url)) continue;

    if (start > cursor) segments.push({ type: "text", value: text.slice(cursor, start) });
    segments.push({ type: "link", value: url, href: url });
    cursor = start + url.length;
  }
  if (cursor < text.length) segments.push({ type: "text", value: text.slice(cursor) });
  return segments;
}
