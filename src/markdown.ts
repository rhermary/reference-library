// Markdown to safe HTML, with citations ([[citekey|label]]), links to notes ([[name]]), files of the
// notes (![[picture.png]]), ==highlights== and maths (math.ts). Pictures get their content from pages.ts.

import DOMPurify from "dompurify";
import { Marked } from "marked";
import { esc } from "./app";
import { LINK, citeLabel, citedPaper } from "./cite";
import { maths } from "./math";
import { isDrawing, isImage, resolve } from "./pages";

/** The note being drawn: links are looked up from its folder. */
let notePath = "";

const marked = new Marked({
  breaks: true,
  extensions: [
    {
      name: "embed",
      level: "inline",
      start: (src) => src.indexOf("![["),
      tokenizer(src) {
        const m = new RegExp(`^!${LINK.source}`).exec(src);
        return m ? { type: "embed", raw: m[0], target: m[1], label: m[2] } : undefined;
      },
      renderer(token) {
        const { target, label } = token as unknown as { target: string; label?: string };
        if (!isImage(target) && !isDrawing(target)) return fileOrNote(target, label);
        // ![[picture.png|300]] is 300 pixels wide.
        const width = /^(\d+)(x\d+)?$/.exec(label ?? "")?.[1];
        return `<img data-file="${esc(target)}" ${isDrawing(target) ? 'class="drawing" title="Open the drawing"' : ""} alt="${esc(width ? target : (label ?? target))}" ${width ? `width="${width}"` : ""}>`;
      },
    },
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
        if (!a) return fileOrNote(token.target, token.label);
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

marked.use(maths);

function fileOrNote(target: string, label?: string): string {
  const path = resolve(target, notePath);
  if (path && !/\.md$/i.test(path)) return `<a href="#" data-file="${esc(target)}">${esc(label ?? target)}</a>`;
  return `<a href="#" class="note-link${path ? "" : " missing"}" data-note="${esc(target)}" ${path ? "" : 'title="Not written yet"'}>${esc(label ?? target)}</a>`;
}

const OUTSIDE = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i;

/** `from` is the path of the note the text is in. */
// The names of notes (^note-…) are only for links to them.
export function renderMarkdown(md: string, from = ""): string {
  notePath = from;
  const box = document.createElement("template");
  box.innerHTML = DOMPurify.sanitize(marked.parse(md.replace(/ \^note-\w+$/gm, ""), { async: false }));
  const local = (link: string) => {
    try {
      return decodeURIComponent(link);
    } catch {
      return link;
    }
  };
  for (const img of box.content.querySelectorAll<HTMLImageElement>("img[src]")) {
    const src = img.getAttribute("src")!;
    if (OUTSIDE.test(src)) continue;
    img.dataset.file = local(src);
    img.removeAttribute("src");
  }
  for (const a of box.content.querySelectorAll<HTMLAnchorElement>("a[href]:not([data-cite], [data-note], [data-file])")) {
    const href = a.getAttribute("href")!;
    if (!OUTSIDE.test(href)) {
      const target = local(href);
      const path = resolve(target, from);
      if (path && !/\.md$/i.test(path)) a.dataset.file = target;
      else a.dataset.note = target.replace(/\.md(?=#|$)/i, "");
      a.setAttribute("href", "#");
      continue;
    }
    a.target = "_blank";
    a.rel = "noopener";
  }
  return box.innerHTML;
}

/** The citekey of the citation that was clicked, if any. */
export function clickedCite(target: EventTarget | null): string | undefined {
  return (target as Element | null)?.closest?.<HTMLElement>("[data-cite]")?.dataset.cite;
}
