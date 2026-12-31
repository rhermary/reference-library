// PDF viewer inside the app (pdf.js). Pages are drawn when they scroll into view,
// with a text layer so text can be selected, and a highlight layer on top.
// Opened PDFs are kept in the browser cache (IndexedDB) so they open instantly
// and offline next time.

import * as pdfjs from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { get, set, del } from "./cache";
import { $ } from "./app";
import * as drive from "./drive";
import "./textlayer.css";
import { bindZoom } from "./zoom";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

const CACHE_LIST = "pdfcache:list";
const CACHE_MAX = 40;

let doc: pdfjs.PDFDocumentProxy | null = null;
let task: pdfjs.PDFDocumentLoadingTask | null = null;
let zoom = 1; // relative to "fit width"
let scale = 1; // CSS pixels per PDF point
let redrawTimer: number | undefined;
/** iOS shows nothing for a canvas bigger than this. */
const MAX_CANVAS_PIXELS = 16_000_000;
/** Goes up when another PDF is opened or the viewer is closed: one still loading is then dropped. */
let opening = 0;
let observer: IntersectionObserver | null = null;

/** Called after each page is drawn, so highlights can be painted on it. */
export const hooks = {
  pageDrawn: (_page: HTMLElement, _n: number) => {},
  /** Before the PDF on screen is taken away. */
  closing: () => {},
  closed: () => {},
};

/** Set while showing a PDF that isn't in the library yet: no note, and something to do after. */
let afterPreview: (() => void) | null = null;

export function currentDoc(): pdfjs.PDFDocumentProxy | null {
  return doc;
}

/** Get a PDF, from this device if it is there. `keep` is whether to keep it here for later. */
export async function loadBytes(path: string, keep = true): Promise<{ bytes: Uint8Array; webUrl: string }> {
  const item = await drive.getItem(path);
  const key = `pdf:${item.id}`;
  const cached = await get<{ eTag: string; bytes: Uint8Array }>(key);
  if (cached && cached.eTag === item.eTag) return { bytes: cached.bytes, webUrl: drive.openInOneDrive(item) };

  const bytes = await drive.downloadById(item.id);
  if (!keep) return { bytes, webUrl: drive.openInOneDrive(item) };
  await set(key, { eTag: item.eTag, bytes });
  // Keep only the most recent PDFs.
  const list = ((await get<string[]>(CACHE_LIST)) ?? []).filter((k) => k !== key);
  list.unshift(key);
  for (const old of list.splice(CACHE_MAX)) await del(old);
  await set(CACHE_LIST, list);
  return { bytes, webUrl: drive.openInOneDrive(item) };
}

/** Delete a PDF, and this device's copy of it. */
export async function removePdf(path: string): Promise<void> {
  const item = await drive.getItemOrNull(path);
  if (!item) return;
  await drive.removeItem(item.id);
  await del(`pdf:${item.id}`);
}

export function showViewer(title: string): void {
  $("viewer").hidden = false;
  $("viewer-title").textContent = title;
  $("viewer-note").hidden = afterPreview !== null;
}

/** Look at a PDF that isn't in the library yet. */
export async function previewPdf(path: string, title: string, onClose: () => void): Promise<void> {
  if (!$("viewer").hidden) closeViewer();
  afterPreview = onClose;
  await openViewer(path, title);
}

/** Open a PDF stored in OneDrive, in place of the one being shown. False if it was closed or replaced before it was ready. */
export async function openViewer(path: string, title: string): Promise<boolean> {
  showViewer(title);
  const mine = ++opening;
  unload();
  const pages = $("viewer-pages");
  pages.innerHTML = `<p class="muted center">Loading the PDF…</p>`;
  try {
    const { bytes, webUrl } = await loadBytes(path);
    if (mine !== opening) return false;
    await showPdf(bytes, webUrl);
  } catch (err) {
    if (mine !== opening) return false;
    pages.innerHTML = `<p class="muted center">Could not open the PDF: ${(err as Error).message}</p>`;
  }
  return mine === opening;
}

/** Display PDF bytes (also used directly by tests). */
export async function showPdf(bytes: Uint8Array, webUrl = ""): Promise<void> {
  $("viewer").hidden = false;
  ($("viewer-external") as HTMLAnchorElement).href = webUrl;
  ($("viewer-external") as HTMLAnchorElement).hidden = !webUrl;
  // pdf.js takes ownership of the buffer it is given, so pass a copy (the cache keeps the original).
  task = pdfjs.getDocument({ data: bytes.slice() });
  doc = await task.promise;
  zoom = 1;
  await layout();
}

function unload(): void {
  observer?.disconnect();
  window.clearTimeout(redrawTimer);
  void task?.destroy();
  task = null;
  doc = null;
}

export function closeViewer(): void {
  if (doc) hooks.closing();
  opening++;
  unload();
  $("viewer-pages").innerHTML = "";
  $("viewer").hidden = true;
  hooks.closed();
  const after = afterPreview;
  afterPreview = null;
  after?.();
}

/** Create one placeholder per page at the right size; draw them lazily. */
async function layout() {
  if (!doc) return;
  observer?.disconnect();
  const pages = $("viewer-pages");
  const first = await doc.getPage(1);
  const base = first.getViewport({ scale: 1 });

  pages.innerHTML = "";
  observer = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        const div = e.target as HTMLElement;
        if (e.isIntersecting && !div.dataset.drawn) {
          div.dataset.drawn = "1";
          void drawPage(div, Number(div.dataset.page));
        } else if (!e.isIntersecting && !div.dataset.drawn) {
          // Drawn at an older zoom and out of sight: free its memory.
          div.querySelector("canvas")?.remove();
        }
      }
    },
    { root: pages, rootMargin: "800px 0px" },
  );
  for (let n = 1; n <= doc.numPages; n++) {
    const div = document.createElement("div");
    div.className = "page";
    div.dataset.page = String(n);
    // Until a page is drawn, assume it has the size of the first one.
    div.dataset.w = String(base.width);
    div.dataset.h = String(base.height);
    const marks = document.createElement("div");
    marks.className = "marks";
    div.appendChild(marks);
    pages.appendChild(div);
  }
  resize();
  for (const div of pages.children) observer.observe(div);
}

/** Set the size of one page. Its canvas, text and highlights follow. */
function sizePage(div: HTMLElement) {
  div.style.width = `${Number(div.dataset.w) * scale}px`;
  div.style.height = `${Number(div.dataset.h) * scale}px`;
  div.style.setProperty("--total-scale-factor", String(scale));
}

function resize() {
  const pages = $("viewer-pages");
  const divs = pages.querySelectorAll<HTMLElement>(".page");
  if (!divs.length) return;
  scale = (Math.min(pages.clientWidth - 16, 1100) / Number(divs[0].dataset.w)) * zoom;
  divs.forEach(sizePage);
}

async function drawPage(div: HTMLElement, n: number) {
  if (!doc) return;
  const page = await doc.getPage(n);
  const drawnAt = scale;
  const viewport = page.getViewport({ scale: drawnAt });
  const ratio = Math.min(window.devicePixelRatio || 1, Math.sqrt(MAX_CANVAS_PIXELS / (viewport.width * viewport.height)));
  div.dataset.w = String(viewport.width / drawnAt);
  div.dataset.h = String(viewport.height / drawnAt);
  sizePage(div);

  const canvas = document.createElement("canvas");
  canvas.width = Math.floor(viewport.width * ratio);
  canvas.height = Math.floor(viewport.height * ratio);
  await page.render({
    canvas,
    viewport,
    transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined,
  }).promise;
  // Zoomed again meanwhile: a newer drawing is on its way.
  if (scale !== drawnAt || !div.isConnected) return;
  div.querySelector("canvas")?.remove();
  div.prepend(canvas);

  // The text layer scales with the page, so it is only built once and a selection survives zooming.
  if (!div.querySelector(".textLayer")) {
    const text = document.createElement("div");
    text.className = "textLayer";
    div.style.setProperty("--scale-round-x", "1px");
    div.style.setProperty("--scale-round-y", "1px");
    div.appendChild(text);
    await new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container: text, viewport }).render();
  }
  hooks.pageDrawn(div, n);
}

/** Scroll to a page, optionally to a vertical position on it (0–1). */
export function goTo(page: number, y = 0, behavior: ScrollBehavior = "smooth"): void {
  const div = $("viewer-pages").querySelector<HTMLElement>(`.page[data-page="${page}"]`);
  if (!div) return;
  const pages = $("viewer-pages");
  const top = pages.scrollTop + div.getBoundingClientRect().top - pages.getBoundingClientRect().top;
  pages.scrollTo({ top: top + y * div.offsetHeight - 60, behavior });
}

/** The page in the middle of the screen. */
export function position(): { page: number; pages: number } | null {
  if (!doc) return null;
  const box = $("viewer-pages").getBoundingClientRect();
  const middle = box.top + box.height / 2;
  const divs = [...$("viewer-pages").querySelectorAll<HTMLElement>(".page")];
  const div = divs.find((d) => d.getBoundingClientRect().bottom >= middle) ?? divs[divs.length - 1];
  return div ? { page: Number(div.dataset.page), pages: doc.numPages } : null;
}

/** A small picture of a page that is drawn. */
export function thumbnail(page: number): string | null {
  const from = $("viewer-pages").querySelector<HTMLCanvasElement>(`.page[data-page="${page}"] canvas`);
  if (!from?.width) return null;
  const to = document.createElement("canvas");
  to.width = 360;
  to.height = Math.round((360 * from.height) / from.width);
  to.getContext("2d")!.drawImage(from, 0, 0, to.width, to.height);
  return to.toDataURL("image/jpeg", 0.8);
}

/** Zoom, keeping the point of the page under (x, y) where it is on screen. */
function zoomAt(factor: number, x: number, y: number) {
  if (!doc) return;
  const pages = $("viewer-pages");
  const divs = [...pages.querySelectorAll<HTMLElement>(".page")];
  const anchor = divs.find((d) => d.getBoundingClientRect().bottom >= y) ?? divs[divs.length - 1];
  if (!anchor) return;
  const before = anchor.getBoundingClientRect();
  zoom = Math.min(5, Math.max(0.4, zoom * factor));
  resize();
  const after = anchor.getBoundingClientRect();
  pages.scrollLeft += after.left + ((x - before.left) / before.width) * after.width - x;
  pages.scrollTop += after.top + ((y - before.top) / before.height) * after.height - y;
  // The pages are stretched while zooming, then drawn again sharply.
  window.clearTimeout(redrawTimer);
  redrawTimer = window.setTimeout(redraw, 200);
}

function redraw() {
  for (const div of $("viewer-pages").querySelectorAll<HTMLElement>(".page")) {
    delete div.dataset.drawn;
    // Observing again reports every page, so the ones in view are drawn.
    observer?.unobserve(div);
    observer?.observe(div);
  }
}

/** Re-fit the pages, e.g. when the side panel opens or closes. */
export function refit(): void {
  const r = $("viewer-pages").getBoundingClientRect();
  zoomAt(1, r.left + r.width / 2, r.top + 60);
}

bindZoom($("viewer-pages"), zoomAt);
window.addEventListener("resize", () => refit());
$("viewer-close").onclick = closeViewer;
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !e.defaultPrevented && !$("viewer").hidden && !document.querySelector("dialog[open]")) closeViewer();
});
