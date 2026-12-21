// Reading a paper: the PDF on the left, its note and highlights on the right.
//
// - Select text in the PDF, pick a colour: a highlight is saved in the database.
// - Highlights already in the PDF (made in Adobe, Preview…) are shown too.
// - The note is Notes/<citekey>.md. Its "## Annotations" section is rewritten
//   from the highlights, like the Obsidian plugin does, so they are searchable.

import DOMPurify from "dompurify";
import { marked } from "marked";
import { $, commit, esc, lib, today } from "./app";
import type { Article, Highlight } from "./db";
import { body, loadNote, saveNote, withAnnotations, type Note } from "./notes";
import { ConflictError } from "./onedrive";
import * as viewer from "./viewer";

const COLORS: Record<string, string> = {
  yellow: "#ffe066",
  green: "#8ce99a",
  blue: "#74c0fc",
  pink: "#faa2c1",
  purple: "#b197fc",
};

type Shown = Highlight & { fromPdf?: boolean };

let paper: Article | null = null;
let note: Note | null = null;
let highlights: Shown[] = [];
let pdfHighlights: Shown[] = [];
let saveTimer: number | undefined;
let dirty = false;

// ---------- Opening and closing ----------

/** Open a paper. `bytes` lets tests pass a PDF directly instead of loading it from OneDrive. */
export async function openPaper(a: Article, bytes?: Uint8Array): Promise<void> {
  paper = a;
  note = null;
  highlights = lib().highlights(a.citekey, a.title);
  pdfHighlights = [];
  document.body.classList.toggle("panel-open", window.innerWidth > 900);
  renderPanelShell();
  renderHighlights();
  void openNote(a);
  if (bytes) {
    viewer.showViewer(a.title);
    await viewer.showPdf(bytes);
    void importPdfHighlights();
  } else if (a.pdf_path) {
    await viewer.openViewer(a.pdf_path, a.title);
    void importPdfHighlights();
  } else {
    viewer.showViewer(a.title);
    $("viewer-pages").innerHTML = `<p class="muted center">No PDF for this paper yet. You can still take notes.</p>`;
    document.body.classList.add("panel-open");
  }
}

viewer.hooks.closed = () => {
  void flushNote();
  paper = null;
  hideToolbar();
  document.body.classList.remove("panel-open");
};

viewer.hooks.pageDrawn = (div, n) => paintPage(div, n);

$("viewer-note").onclick = () => {
  document.body.classList.toggle("panel-open");
  if (window.innerWidth > 900) viewer.refit();
};

// ---------- Side panel ----------

function renderPanelShell() {
  $("reader-panel").innerHTML = `
    <div class="tabs">
      <button data-tab="note" class="on">Note</button>
      <button data-tab="highlights">Highlights <span id="hl-count"></span></button>
      <span class="grow"></span>
      <span id="note-state" class="muted small"></span>
    </div>
    <div id="tab-note">
      <div class="row note-tools">
        <button class="ghost small" id="note-mode">Preview</button>
        <span class="muted small">Notes/${esc(paper!.citekey)}.md</span>
      </div>
      <div id="note-conflict" class="warn" hidden></div>
      <textarea id="note-text" spellcheck="true" placeholder="Loading the note…" disabled></textarea>
      <div id="note-preview" class="markdown" hidden></div>
    </div>
    <div id="tab-highlights" hidden><ul id="hl-list"></ul></div>`;

  $("reader-panel").querySelectorAll<HTMLButtonElement>("[data-tab]").forEach((b) => {
    b.onclick = () => {
      $("reader-panel").querySelectorAll("[data-tab]").forEach((x) => x.classList.toggle("on", x === b));
      $("tab-note").hidden = b.dataset.tab !== "note";
      $("tab-highlights").hidden = b.dataset.tab !== "highlights";
    };
  });
  $("note-mode").onclick = togglePreview;
  // [[citekey]] links open that paper.
  $("note-preview").onclick = async (e) => {
    const key = (e.target as HTMLElement).closest<HTMLElement>("[data-cite]")?.dataset.cite;
    if (!key) return;
    e.preventDefault();
    const target = lib().search({ text: key, limit: 20 }).find((x) => x.citekey === key);
    if (!target) return setState(`${key} is not in the library`);
    await flushNote();
    viewer.closeViewer();
    await openPaper(target);
  };
  ($("note-text") as HTMLTextAreaElement).oninput = () => {
    dirty = true;
    setState("Unsaved");
    scheduleSave();
  };
}

function setState(text: string) {
  const el = document.getElementById("note-state");
  if (el) el.textContent = text;
}

// ---------- Note ----------

async function openNote(a: Article) {
  try {
    note = await loadNote(a);
    if (paper !== a) return;
    const area = $("note-text") as HTMLTextAreaElement;
    area.value = body(note.text);
    area.disabled = false;
    area.placeholder = "Write your notes in Markdown. Link other papers with [[citekey]].";
    setState(note.localOnly ? "On this device only" : note.eTag ? "Saved" : "New note");
  } catch (err) {
    setState(`Could not load the note: ${(err as Error).message}`);
  }
}

function scheduleSave(delay = 2000) {
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => void flushNote(), delay);
}

/** Save the note now: the text written by hand plus the Annotations section. */
async function flushNote(force = false) {
  window.clearTimeout(saveTimer);
  if (!note || !paper || (!dirty && !force)) return;
  const text = withAnnotations(($("note-text") as HTMLTextAreaElement).value, allHighlights());
  setState("Saving…");
  try {
    note = await saveNote({ ...note, text }, force);
    dirty = false;
    setState(note.localOnly ? "Saved on this device only" : "Saved");
  } catch (err) {
    if (err instanceof ConflictError) showConflict();
    else setState(`Not saved: ${(err as Error).message}`);
  }
}

function showConflict() {
  setState("Changed elsewhere");
  const box = $("note-conflict");
  box.hidden = false;
  box.innerHTML = `This note was changed somewhere else (Obsidian or another device) since you opened it.
    <div class="row"><button class="small" id="nc-mine">Keep my version</button>
    <button class="small ghost" id="nc-theirs">Load the other version</button></div>`;
  $("nc-mine").onclick = async () => {
    box.hidden = true;
    await flushNote(true);
  };
  $("nc-theirs").onclick = async () => {
    box.hidden = true;
    dirty = false;
    if (paper) await openNote(paper);
  };
}

function togglePreview() {
  const area = $("note-text") as HTMLTextAreaElement;
  const preview = $("note-preview");
  const showing = !preview.hidden;
  if (!showing) {
    const md = withAnnotations(area.value, allHighlights())
      .replace(/^---\n[\s\S]*?\n---\n/, "") // frontmatter
      .replace(/\[\[([^\]|]+)(\|([^\]]+))?\]\]/g, (_, key, __, label) => `<a href="#" data-cite="${esc(key)}">${esc(label ?? key)}</a>`)
      .replace(/==([^=]+)==/g, "<mark>$1</mark>");
    preview.innerHTML = DOMPurify.sanitize(marked.parse(md, { async: false }) as string);
  }
  preview.hidden = showing;
  area.hidden = !showing;
  $("note-mode").textContent = showing ? "Preview" : "Edit";
}

// ---------- Highlights ----------

function allHighlights(): Shown[] {
  return [...highlights, ...pdfHighlights].sort((a, b) => a.page - b.page || (a.rects[0]?.y ?? 0) - (b.rects[0]?.y ?? 0));
}

function paintPage(div: HTMLElement, n: number) {
  const marks = div.querySelector<HTMLElement>(".marks");
  if (!marks) return;
  // Highlights stored in the PDF file are already drawn by pdf.js on the canvas.
  marks.innerHTML = highlights
    .filter((h) => h.page === n)
    .flatMap((h) =>
      h.rects.map(
        (r) =>
          `<div class="mark" data-id="${esc(h.id)}" style="left:${r.x * 100}%;top:${r.y * 100}%;width:${r.w * 100}%;height:${r.h * 100}%;background:${COLORS[h.color] ?? h.color}"></div>`,
      ),
    )
    .join("");
}

function repaint() {
  $("viewer-pages")
    .querySelectorAll<HTMLElement>(".page[data-drawn]")
    .forEach((div) => paintPage(div, Number(div.dataset.page)));
  renderHighlights();
}

function renderHighlights() {
  const list = document.getElementById("hl-list");
  if (!list) return;
  const all = allHighlights();
  $("hl-count").textContent = all.length ? `(${all.length})` : "";
  list.innerHTML = all.length
    ? all
        .map(
          (h) => `<li data-id="${esc(h.id)}">
        <div class="hl-head"><span class="dot" style="background:${COLORS[h.color] ?? h.color}"></span>
          <button class="link" data-go>p. ${h.page}</button>
          ${h.fromPdf ? `<span class="muted small">in the PDF file</span>` : `<button class="link danger" data-del>Delete</button>`}</div>
        <blockquote data-go>${esc(h.text)}</blockquote>
        ${h.fromPdf ? (h.comment ? `<p class="small">${esc(h.comment)}</p>` : "") : `<textarea data-comment rows="1" placeholder="Comment…">${esc(h.comment)}</textarea>`}
      </li>`,
        )
        .join("")
    : `<li class="muted">Select text in the PDF to highlight it.</li>`;

  list.onclick = async (e) => {
    const t = e.target as HTMLElement;
    const li = t.closest<HTMLElement>("li[data-id]");
    const h = all.find((x) => x.id === li?.dataset.id);
    if (!h) return;
    if (t.closest("[data-go]")) viewer.goTo(h.page, h.rects[0]?.y ?? 0);
    if (t.closest("[data-del]")) {
      await commit({ kind: "highlight-delete", id: h.id });
      highlights = highlights.filter((x) => x.id !== h.id);
      repaint();
      dirty = true;
      scheduleSave(500);
    }
  };
  list.querySelectorAll<HTMLTextAreaElement>("textarea[data-comment]").forEach((ta) => {
    ta.onchange = async () => {
      const id = ta.closest<HTMLElement>("li")!.dataset.id!;
      await commit({ kind: "highlight-edit", id, comment: ta.value });
      const h = highlights.find((x) => x.id === id);
      if (h) h.comment = ta.value;
      dirty = true;
      scheduleSave(500);
    };
  });
}

// ---------- Creating highlights from a text selection ----------

const toolbar = document.createElement("div");
toolbar.id = "hl-toolbar";
toolbar.hidden = true;
toolbar.innerHTML = Object.entries(COLORS)
  .map(([name, c]) => `<button data-color="${name}" title="Highlight ${name}" style="background:${c}"></button>`)
  .join("");
document.body.appendChild(toolbar);

function hideToolbar() {
  toolbar.hidden = true;
}

function selectionInPdf(): Range | null {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const range = sel.getRangeAt(0);
  const node = range.commonAncestorContainer;
  const el = node instanceof Element ? node : node.parentElement;
  return el?.closest("#viewer-pages") ? range : null;
}

function onSelectionEnd() {
  if (!paper) return;
  const range = selectionInPdf();
  if (!range || !range.toString().trim()) return hideToolbar();
  const r = range.getBoundingClientRect();
  toolbar.hidden = false;
  const top = r.top > 60 ? r.top - 48 : r.bottom + 8;
  toolbar.style.top = `${top + window.scrollY}px`;
  toolbar.style.left = `${Math.max(8, Math.min(window.innerWidth - 200, r.left + r.width / 2 - 95))}px`;
}

document.addEventListener("pointerup", () => setTimeout(onSelectionEnd, 10));
// iOS changes the selection with handles, without pointer events on the page.
document.addEventListener("selectionchange", () => {
  window.clearTimeout((onSelectionEnd as any).t);
  (onSelectionEnd as any).t = window.setTimeout(onSelectionEnd, 400);
});
// Keep the selection when the toolbar is tapped.
toolbar.addEventListener("pointerdown", (e) => e.preventDefault());

toolbar.addEventListener("click", async (e) => {
  const color = (e.target as HTMLElement).dataset.color;
  const range = selectionInPdf();
  if (!color || !range || !paper) return;

  // One highlight per page the selection covers.
  const byPage = new Map<number, { rects: Highlight["rects"]; el: HTMLElement }>();
  for (const cr of range.getClientRects()) {
    if (cr.width < 1 || cr.height < 1) continue;
    const el = document.elementsFromPoint(cr.left + cr.width / 2, cr.top + cr.height / 2).find((x) => x.classList.contains("page")) as
      | HTMLElement
      | undefined;
    if (!el) continue;
    const pr = el.getBoundingClientRect();
    const n = Number(el.dataset.page);
    const entry = byPage.get(n) ?? { rects: [], el };
    entry.rects.push({ x: (cr.left - pr.left) / pr.width, y: (cr.top - pr.top) / pr.height, w: cr.width / pr.width, h: cr.height / pr.height });
    byPage.set(n, entry);
  }
  const text = range.toString().replace(/\s+/g, " ").trim();
  for (const [page, { rects }] of byPage) {
    const h: Highlight = {
      id: crypto.randomUUID(),
      citekey: paper.citekey,
      title: paper.title,
      page,
      rects: mergeRects(rects),
      text: byPage.size === 1 ? text : `${text} (part)`,
      color,
      comment: "",
      created: new Date().toISOString(),
    };
    await commit({ kind: "highlight", highlight: h });
    highlights.push(h);
  }
  window.getSelection()?.removeAllRanges();
  hideToolbar();
  repaint();
  dirty = true;
  scheduleSave(500);
});

/** Merge the many small rects of a line into one per line. */
function mergeRects(rects: Highlight["rects"]): Highlight["rects"] {
  const lines: Highlight["rects"] = [];
  for (const r of [...rects].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.y - r.y) < r.h * 0.5 && r.x <= last.x + last.w + 0.01) {
      const right = Math.max(last.x + last.w, r.x + r.w);
      last.y = Math.min(last.y, r.y);
      last.h = Math.max(last.h, r.h);
      last.w = right - last.x;
    } else lines.push({ ...r });
  }
  return lines;
}

// ---------- Highlights already in the PDF (Adobe, Preview…) ----------

async function importPdfHighlights() {
  const doc = viewer.currentDoc();
  if (!doc || !paper) return;
  const found: Shown[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const annots = (await page.getAnnotations()).filter((a: any) => a.subtype === "Highlight" && a.quadPoints);
    if (!annots.length) continue;
    const vp = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    for (const a of annots as any[]) {
      const q: number[] = Array.from(a.quadPoints);
      const rects: Highlight["rects"] = [];
      const boxes: { x0: number; x1: number; y0: number; y1: number }[] = [];
      for (let i = 0; i + 7 < q.length; i += 8) {
        const xs = [q[i], q[i + 2], q[i + 4], q[i + 6]];
        const ys = [q[i + 1], q[i + 3], q[i + 5], q[i + 7]];
        const box = { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
        boxes.push(box);
        const [vx0, vy0] = vp.convertToViewportPoint(box.x0, box.y1);
        const [vx1, vy1] = vp.convertToViewportPoint(box.x1, box.y0);
        rects.push({ x: vx0 / vp.width, y: vy0 / vp.height, w: (vx1 - vx0) / vp.width, h: (vy1 - vy0) / vp.height });
      }
      // The highlighted words: text items whose middle falls inside a quad.
      const words = content.items
        .filter((it: any) => {
          if (!("str" in it) || !it.str.trim()) return false;
          const x = it.transform[4] + it.width / 2;
          const y = it.transform[5] + it.height / 2;
          return boxes.some((b) => x >= b.x0 - 1 && x <= b.x1 + 1 && y >= b.y0 - 1 && y <= b.y1 + 1);
        })
        .map((it: any) => it.str);
      const c = a.color ? Array.from(a.color as Uint8ClampedArray) : [255, 224, 102];
      found.push({
        id: `pdf-${n}-${a.id}`,
        citekey: paper.citekey,
        title: paper.title,
        page: n,
        rects,
        text: words.join(" ").replace(/\s+/g, " ").trim() || "(highlight)",
        color: `rgb(${c.join(",")})`,
        comment: a.contentsObj?.str ?? "",
        created: today(),
        fromPdf: true,
      });
    }
  }
  if (!found.length) return;
  pdfHighlights = found;
  repaint();
}
