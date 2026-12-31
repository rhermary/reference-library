// Maths in notes: $…$ in a line, $$…$$ on their own, as in Obsidian. The text first gets a place for each
// formula, and KaTeX draws them once they are on the page. It is only loaded when there is one.

import type { MarkedExtension } from "marked";
import { esc } from "./app";

const DISPLAY = /^\$\$([\s\S]+?)\$\$/;
/** Not around spaces, nor before a digit, so that "$5 and $10" stays as it is. */
const INLINE = /^\$((?:\\[^\n]|[^\\$\s])(?:(?:\\[^\n]|[^\\$\n])*?(?:\\[^\n]|[^\\$\s]))?)\$(?!\d)/;

const place = (tex: string, display: boolean) => {
  watch();
  return `<span class="${display ? "math display" : "math"}" data-tex="${esc(tex)}">${esc(tex)}</span>`;
};

export const maths: MarkedExtension = {
  extensions: [
    {
      name: "mathBlock",
      level: "block",
      start: (src) => {
        const m = /(?:^|\n) {0,3}\$\$/.exec(src);
        return m ? m.index + m[0].length - 2 : undefined;
      },
      tokenizer(src) {
        const m = /^ {0,3}\$\$([\s\S]+?)\$\$[ \t]*(?:\n+|$)/.exec(src);
        return m ? { type: "mathBlock", raw: m[0], tex: m[1].trim() } : undefined;
      },
      renderer: (token) => `<p>${place(token.tex, true)}</p>\n`,
    },
    {
      name: "math",
      level: "inline",
      start: (src) => src.indexOf("$"),
      tokenizer(src) {
        const display = DISPLAY.exec(src);
        const m = display ?? INLINE.exec(src);
        return m ? { type: "math", raw: m[0], tex: m[1].trim(), display: !!display } : undefined;
      },
      renderer: (token) => place(token.tex, token.display),
    },
  ],
};

let watching = false;

/** Draw every formula that comes on the page from now on. */
function watch(): void {
  if (watching) return;
  watching = true;
  void import("./mathdraw")
    .then(({ draw }) => {
      const fill = (root: ParentNode) => root.querySelectorAll<HTMLElement>("[data-tex]").forEach(draw);
      new MutationObserver((changes) => {
        for (const c of changes) for (const n of c.addedNodes) if (n instanceof Element && n.parentElement) fill(n.parentElement);
      }).observe(document.body, { childList: true, subtree: true });
      fill(document);
    })
    .catch(() => {
      // Offline before it was ever loaded: the formulas stay as they were typed.
      watching = false;
    });
}
