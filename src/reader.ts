// Reading a paper: the PDF on the left, its note and highlights on the right.
//
// - Select text in the PDF, pick a colour: a highlight is saved in the database.
// - Highlights already in the PDF (made in Adobe, Preview…) are shown too.
// - The note and the list of highlights are in notepanel.ts.

import { $, commit, esc, today } from "./app";
import type { Article, Highlight } from "./db";
import { COLORS, NotePanel, type Shown } from "./notepanel";
import { openCited, popupHooks } from "./notepopup";
import * as viewer from "./viewer";

let paper: Article | null = null;

const panel = new NotePanel($("reader-panel"), {
  onCite: (key) => void openCited(key),
  onGo: (h) => viewer.goTo(h.page, h.rects[0]?.y ?? 0),
  onHighlights: () => repaint(),
});

// The pop-up may show the same note: save ours first, and pick up its changes after.
popupHooks.before = () => panel.flush();
popupHooks.after = () => void panel.reload().then(repaint);

// ---------- Opening and closing ----------

/** Open a paper, optionally at a highlight. `bytes` lets tests pass a PDF directly instead of loading it from OneDrive. */
export async function openPaper(a: Article, { at, bytes }: { at?: Shown; bytes?: Uint8Array } = {}): Promise<void> {
  if (paper) viewer.closeViewer();
  paper = a;
  document.body.classList.toggle("panel-open", window.innerWidth > 900 || !a.pdf_path);
  void panel.open(a);
  if (bytes) {
    viewer.showViewer(a.title);
    await viewer.showPdf(bytes);
  } else if (a.pdf_path) {
    await viewer.openViewer(a.pdf_path, a.title);
  } else {
    viewer.showViewer(a.title);
    $("viewer-pages").innerHTML = `<p class="muted center">No PDF for this paper yet. You can still take notes.</p>`;
    return;
  }
  if (at && paper === a) viewer.goTo(at.page, at.rects[0]?.y ?? 0);
  await importPdfHighlights();
}

viewer.hooks.closed = () => {
  void panel.close();
  paper = null;
  hideToolbar();
  document.body.classList.remove("panel-open");
};

viewer.hooks.pageDrawn = (div, n) => paintPage(div, n);

$("viewer-note").onclick = () => {
  document.body.classList.toggle("panel-open");
  if (window.innerWidth > 900) viewer.refit();
};

// ---------- Highlights on the pages ----------

function paintPage(div: HTMLElement, n: number) {
  const marks = div.querySelector<HTMLElement>(".marks");
  if (!marks) return;
  // Highlights stored in the PDF file are already drawn by pdf.js on the canvas.
  marks.innerHTML = panel.highlights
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
  const added: Highlight[] = [];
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
    added.push(h);
  }
  panel.add(added);
  window.getSelection()?.removeAllRanges();
  hideToolbar();
  repaint();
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
  const a = paper;
  if (!doc || !a) return;
  const found: Shown[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const annots = (await page.getAnnotations()).filter((x: any) => x.subtype === "Highlight" && x.quadPoints);
    if (!annots.length) continue;
    const vp = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    for (const annot of annots as any[]) {
      const q: number[] = Array.from(annot.quadPoints);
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
      const c = annot.color ? Array.from(annot.color as Uint8ClampedArray) : [255, 224, 102];
      found.push({
        id: `pdf-${n}-${annot.id}`,
        citekey: a.citekey,
        title: a.title,
        page: n,
        rects,
        text: words.join(" ").replace(/\s+/g, " ").trim() || "(highlight)",
        color: `rgb(${c.join(",")})`,
        comment: annot.contentsObj?.str ?? "",
        created: today(),
        fromPdf: true,
      });
    }
  }
  if (paper === a) panel.setPdfHighlights(found);
}
