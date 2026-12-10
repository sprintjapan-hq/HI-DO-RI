export type LinkifySegment =
  | { type: "text"; value: string }
  | { type: "link"; value: string; href: string };

// http:// と https:// だけを対象にする（大文字小文字は区別しない）。
// javascript: などはここに一致しないので、リンクにならない。
const URL_START = /https?:\/\//gi;

// URL の途中に来ない文字：空白（全角空白を含む）、制御文字、<>"'`、
// 日本語などの全角文字（ひらがな・カタカナ・漢字・全角記号）。
// これで「１丁目４０−１６https://…」のように直前に全角文字が続いていても、https:// から正しく始まる。
const URL_STOP =
  /[\s\u0000-\u001f\u007f<>"'`\u00a0\u2000-\u206f\u2190-\u2bff\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef]/;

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
    while (end < text.length && !URL_STOP.test(text[end])) end++;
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
