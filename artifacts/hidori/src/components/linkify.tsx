import { Fragment } from "react";

import { splitLinks } from "@/lib/linkify";

/**
 * 文章の中の http:// / https:// の URL を自動でリンクにし、別タブで開く。
 * 文字は React の普通のテキストとして描くので、HTML としては解釈されない。
 * 改行は、親要素の whitespace-pre-wrap がそのまま効く。
 */
export function Linkify({ text }: { text: string }) {
  return (
    <>
      {splitLinks(text).map((segment, index) =>
        segment.type === "link" ? (
          <a
            key={index}
            href={segment.href}
            target="_blank"
            rel="noopener noreferrer"
            className="[overflow-wrap:anywhere] text-primary underline underline-offset-2 hover:opacity-80"
            data-testid="link-auto-url"
          >
            {segment.value}
          </a>
        ) : (
          <Fragment key={index}>{segment.value}</Fragment>
        ),
      )}
    </>
  );
}
