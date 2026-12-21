// Markdown to safe HTML, with citations ([[citekey|label]]) and ==highlights==.

import DOMPurify from "dompurify";
import { Marked } from "marked";
import { esc } from "./app";
import { LINK, citeLabel, citedPaper } from "./cite";

const marked = new Marked({
  breaks: true,
  extensions: [
    {
      name: "cite",
      level: "inline",
      start: (src) => src.indexOf("[["),
      tokenizer(src) {
        const m = new RegExp(`^${LINK.source}`).exec(src);
        return m ? { type: "cite", raw: m[0], target: m[1], label: m[2] } : undefined;
      },
      renderer(token) {
        const a = citedPaper(token.target);
        if (!a) return `<span class="muted">${esc(token.label ?? token.target)}</span>`;
        return `<a href="#" class="cite" data-cite="${esc(a.citekey)}" title="${esc(a.title)}">[${esc(token.label ?? citeLabel(a))}]</a>`;
      },
    },
    {
      name: "mark",
      level: "inline",
      start: (src) => src.indexOf("=="),
      tokenizer(src) {
        const m = /^==(?=\S)([^\n]*?\S)==/.exec(src);
        return m ? { type: "mark", raw: m[0], tokens: this.lexer.inlineTokens(m[1]) } : undefined;
      },
      renderer(token) {
        return `<mark>${this.parser.parseInline(token.tokens ?? [])}</mark>`;
      },
    },
  ],
});

export function renderMarkdown(md: string): string {
  const box = document.createElement("template");
  box.innerHTML = DOMPurify.sanitize(marked.parse(md, { async: false }));
  for (const a of box.content.querySelectorAll<HTMLAnchorElement>("a[href]:not([data-cite])")) {
    a.target = "_blank";
    a.rel = "noopener";
  }
  return box.innerHTML;
}

/** The citekey of the citation that was clicked, if any. */
export function clickedCite(target: EventTarget | null): string | undefined {
  return (target as Element | null)?.closest?.<HTMLElement>("[data-cite]")?.dataset.cite;
}
