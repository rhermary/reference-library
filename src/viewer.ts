// PDF viewer inside the app (pdf.js). Pages are drawn when they scroll into view,
// with a text layer so text can be selected, and a highlight layer on top.
// Opened PDFs are kept in the browser cache (IndexedDB) so they open instantly
// and offline next time.

import * as pdfjs from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { get, set, del } from "idb-keyval";
import { $ } from "./app";
import * as drive from "./onedrive";
import "./textlayer.css";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

const CACHE_LIST = "pdfcache:list";
const CACHE_MAX = 40;

let doc: pdfjs.PDFDocumentProxy | null = null;
let task: pdfjs.PDFDocumentLoadingTask | null = null;
let zoom = 1; // relative to "fit width"
let observer: IntersectionObserver | null = null;

/** Called after each page is drawn, so highlights can be painted on it. */
export const hooks = {
  pageDrawn: (_page: HTMLElement, _n: number) => {},
  closed: () => {},
};

export function currentDoc(): pdfjs.PDFDocumentProxy | null {
  return doc;
}

async function loadBytes(path: string): Promise<{ bytes: Uint8Array; webUrl: string }> {
  const item = await drive.getItem(path);
  const key = `pdf:${item.id}`;
  const cached = await get<{ eTag: string; bytes: Uint8Array }>(key);
  if (cached && cached.eTag === item.eTag) return { bytes: cached.bytes, webUrl: item.webUrl };

  const bytes = await drive.downloadById(item.id);
  await set(key, { eTag: item.eTag, bytes });
  // Keep only the most recent PDFs.
  const list = ((await get<string[]>(CACHE_LIST)) ?? []).filter((k) => k !== key);
  list.unshift(key);
  for (const old of list.splice(CACHE_MAX)) await del(old);
  await set(CACHE_LIST, list);
  return { bytes, webUrl: item.webUrl };
}

export function showViewer(title: string): void {
  $("viewer").hidden = false;
  document.body.classList.add("viewing");
  $("viewer-title").textContent = title;
}

/** Open a PDF stored in OneDrive. */
export async function openViewer(path: string, title: string): Promise<void> {
  showViewer(title);
  const pages = $("viewer-pages");
  pages.innerHTML = `<p class="muted center">Loading the PDF…</p>`;
  try {
    const { bytes, webUrl } = await loadBytes(path);
    await showPdf(bytes, webUrl);
  } catch (err) {
    pages.innerHTML = `<p class="muted center">Could not open the PDF: ${(err as Error).message}</p>`;
  }
}

/** Display PDF bytes (also used directly by tests). */
export async function showPdf(bytes: Uint8Array, webUrl = ""): Promise<void> {
  $("viewer").hidden = false;
  document.body.classList.add("viewing");
  ($("viewer-external") as HTMLAnchorElement).href = webUrl;
  ($("viewer-external") as HTMLAnchorElement).hidden = !webUrl;
  // pdf.js takes ownership of the buffer it is given, so pass a copy (the cache keeps the original).
  task = pdfjs.getDocument({ data: bytes.slice() });
  doc = await task.promise;
  zoom = 1;
  await layout();
}

export function closeViewer(): void {
  observer?.disconnect();
  void task?.destroy();
  task = null;
  doc = null;
  $("viewer-pages").innerHTML = "";
  $("viewer").hidden = true;
  document.body.classList.remove("viewing");
  hooks.closed();
}

/** Create one placeholder per page at the right size; draw them lazily. */
async function layout() {
  if (!doc) return;
  observer?.disconnect();
  const pages = $("viewer-pages");
  const width = Math.min(pages.clientWidth - 16, 1100);
  const first = await doc.getPage(1);
  const base = first.getViewport({ scale: 1 });
  const scale = (width / base.width) * zoom;

  pages.innerHTML = "";
  observer = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        const div = e.target as HTMLElement;
        if (e.isIntersecting && !div.dataset.drawn) {
          div.dataset.drawn = "1";
          void drawPage(div, Number(div.dataset.page), scale);
        }
      }
    },
    { root: pages, rootMargin: "800px 0px" },
  );
  for (let n = 1; n <= doc.numPages; n++) {
    const div = document.createElement("div");
    div.className = "page";
    div.dataset.page = String(n);
    div.style.width = `${base.width * scale}px`;
    div.style.height = `${base.height * scale}px`;
    const marks = document.createElement("div");
    marks.className = "marks";
    div.appendChild(marks);
    pages.appendChild(div);
    observer.observe(div);
  }
}

async function drawPage(div: HTMLElement, n: number, scale: number) {
  if (!doc) return;
  const page = await doc.getPage(n);
  const viewport = page.getViewport({ scale });
  const ratio = window.devicePixelRatio || 1;

  const canvas = document.createElement("canvas");
  canvas.width = Math.floor(viewport.width * ratio);
  canvas.height = Math.floor(viewport.height * ratio);
  canvas.style.width = `${viewport.width}px`;
  canvas.style.height = `${viewport.height}px`;
  div.prepend(canvas);
  await page.render({
    canvas,
    viewport,
    transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : undefined,
  }).promise;

  const text = document.createElement("div");
  text.className = "textLayer";
  div.style.setProperty("--total-scale-factor", String(scale));
  div.style.setProperty("--scale-round-x", "1px");
  div.style.setProperty("--scale-round-y", "1px");
  div.appendChild(text);
  await new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container: text, viewport }).render();
  hooks.pageDrawn(div, n);
}

/** Scroll to a page, optionally to a vertical position on it (0–1). */
export function goTo(page: number, y = 0): void {
  const div = $("viewer-pages").querySelector<HTMLElement>(`.page[data-page="${page}"]`);
  if (!div) return;
  $("viewer-pages").scrollTo({ top: div.offsetTop + y * div.offsetHeight - 60, behavior: "smooth" });
}

function setZoom(factor: number) {
  zoom = Math.min(4, Math.max(0.5, zoom * factor));
  const pages = $("viewer-pages");
  const pos = pages.scrollTop / Math.max(1, pages.scrollHeight);
  void layout().then(() => (pages.scrollTop = pos * pages.scrollHeight));
}

/** Re-fit the pages, e.g. when the side panel opens or closes. */
export function refit(): void {
  if (doc) setZoom(1);
}

$("viewer-close").onclick = closeViewer;
$("viewer-in").onclick = () => setZoom(1.25);
$("viewer-out").onclick = () => setZoom(0.8);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("viewer").hidden) closeViewer();
});
