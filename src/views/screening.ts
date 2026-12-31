// Going through papers fast: a short list, page 1 of the PDF (or the abstract when there is no PDF),
// and one tap or key per status, which moves on to the next paper.

import { $, app, commit, esc, lib, online } from "../app";
import { get, set } from "../cache";
import { citeLabel } from "../cite";
import { TO_READ, type Article } from "../db";
import { findAbstract } from "../lookup";
import { withPdf } from "../pdfsource";
import { shortVenue } from "../venues";
import { filters } from "./sidebar";

/** Papers taken at a time. The next ones follow when these are done. */
const BATCH = 200;
const NOT_READ = 0;
/** The order of the buttons; other statuses come after. "Not Read" is what papers have before. */
const ORDER = [TO_READ, 2, 5, 3, 4, 1];

let rows: Article[] = [];
let at = 0;
/** Papers given a status here. */
const done = new Set<string>();
let undo: { a: Article; read: number }[] = [];
let total = 0;
let search: Parameters<ReturnType<typeof lib>["find"]>[0] = {};
let statuses: { read: number; meaning: string }[] = [];

const key = (a: Article) => `${a.citekey}\n${a.title}`;
const isOpen = () => !$("screen").hidden;

export function initScreening(): void {
  $("screen-btn").onclick = open;
  $("screen-close").onclick = close;
  $("screen-undo").onclick = () => void goBack();
  $("screen-list").onclick = (e) => {
    const i = (e.target as HTMLElement).closest<HTMLElement>("[data-n]")?.dataset.n;
    if (i !== undefined) show(Number(i));
  };
  $("screen-statuses").onclick = (e) => {
    const read = (e.target as HTMLElement).closest<HTMLElement>("[data-read]")?.dataset.read;
    if (read !== undefined) void choose(Number(read));
  };
  $("screen-skip").onclick = () => next();
  $("screen-paper").addEventListener("click", (e) => {
    const act = (e.target as HTMLElement).closest<HTMLElement>("[data-act]")?.dataset.act;
    if (act) act === "open" ? openPdf() : openNote();
  });
  // Another page chosen in the sidebar or in the tabs takes its place.
  for (const id of ["nav", "tabs"])
    $(id).addEventListener("click", (e) => (e.target as HTMLElement).closest("[data-go], [data-project], [data-map], [data-topic]") && isOpen() && close(), true);
  // Before the reader's own keys, so that Escape closes one thing at a time.
  document.addEventListener("keydown", onKey, true);
}

function open(): void {
  const read = filters.read ?? NOT_READ;
  search = { text: $<HTMLInputElement>("q").value, ...filters, read };
  statuses = lib().statuses().filter((s) => s.read !== NOT_READ);
  const place = (r: number) => (ORDER.includes(r) ? ORDER.indexOf(r) : ORDER.length);
  statuses.sort((a, b) => place(a.read) - place(b.read));
  done.clear();
  undo = [];
  const found = lib().find({ ...search, limit: BATCH });
  rows = found.papers;
  total = found.total;
  at = 0;
  $("screen").hidden = false;
  $("screen-title").textContent = filters.project ?? (search.text || "Library");
  drawList();
  show(0);
  $("screen-close").focus({ preventScroll: true });
}

function close(): void {
  $("screen").hidden = true;
  $("screen-page").innerHTML = "";
  pages.clear();
  shownFor = "";
  app.refresh();
}

/** Draw again after a paper changed in the reader or in its note. */
export function screeningChanged(): void {
  if (!isOpen()) return;
  rows = rows.map((a) => lib().get(a.citekey, a.title) ?? a);
  drawList();
  drawStatuses();
}

const meta = (a: Article) => [citeLabel(a).replace(/, \d+$/, ""), [shortVenue(a.venue), a.year].filter(Boolean).join(" ")].filter(Boolean).join(" · ");

function drawList(): void {
  $("screen-list").innerHTML = rows
    .map(
      (a, i) => `<li><button class="status-card" data-status="${a.read}" data-n="${i}" ${i === at ? 'aria-current="true"' : ""}>
        <span class="title">${esc(a.title)}</span><span class="meta">${esc(meta(a))}</span></button></li>`,
    )
    .join("");
}

function drawStatuses(): void {
  const a = rows[at];
  $("screen-statuses").innerHTML = a
    ? statuses
        .map((s, i) => `<button class="${s.read === a.read ? "" : "ghost"}" data-read="${s.read}" aria-pressed="${s.read === a.read}">${i < 9 ? `<kbd>${i + 1}</kbd> ` : ""}${esc(s.meaning)}</button>`)
        .join("")
    : "";
  const left = total - done.size;
  $("screen-left").textContent = `${left.toLocaleString()} left`;
  $("screen-undo").toggleAttribute("disabled", !undo.length);
  $("screen-skip").toggleAttribute("disabled", !a);
}

function show(i: number): void {
  at = i;
  const a = rows[i];
  $("screen-list").querySelectorAll<HTMLElement>("[data-n]").forEach((b) => b.toggleAttribute("aria-current", Number(b.dataset.n) === i));
  const row = $("screen-list").querySelector<HTMLElement>(`[data-n="${i}"]`);
  row?.setAttribute("aria-current", "true");
  row?.scrollIntoView({ block: "nearest" });
  $("screen-paper").innerHTML = a
    ? `<div><h2>${esc(a.title)}</h2><p class="muted">${esc(meta(a))}</p></div>
       ${online() ? `<button class="ghost small" data-act="note">Note</button>` : ""}
       ${a.pdf_path ? `<button class="small" data-act="open">Open PDF</button>` : ""}`
    : "";
  drawStatuses();
  void drawPage(a);
}

/** The next paper without a decision, after this one if possible. */
function next(): void {
  const waiting = (i: number) => rows[i] && !done.has(key(rows[i]));
  for (let i = at + 1; i < rows.length; i++) if (waiting(i)) return show(i);
  // The papers done have left the search, unless their status didn't change.
  const have = new Set(rows.map(key));
  const more = total > rows.length ? lib().find({ ...search, limit: BATCH + rows.length }).papers.filter((a) => !have.has(key(a))) : [];
  if (more.length) {
    const from = rows.length;
    rows.push(...more);
    drawList();
    return show(from);
  }
  // Those skipped.
  const first = rows.findIndex((_, i) => i !== at && waiting(i));
  if (first >= 0) return show(first);
  show(waiting(at) ? at : rows.length);
}

async function choose(read: number): Promise<void> {
  const a = rows[at];
  if (!a) return;
  undo.push({ a, read: a.read });
  done.add(key(a));
  setRow(at, read);
  next();
  await commit({ kind: "status", citekey: a.citekey, title: a.title, read });
}

function setRow(i: number, read: number): void {
  rows[i] = { ...rows[i], read };
  $("screen-list").querySelector<HTMLElement>(`[data-n="${i}"]`)!.dataset.status = String(read);
}

async function goBack(): Promise<void> {
  const last = undo.pop();
  if (!last) return;
  const i = rows.findIndex((r) => key(r) === key(last.a));
  // Given a status twice: it is still done.
  if (!undo.some((u) => key(u.a) === key(last.a))) done.delete(key(last.a));
  setRow(i, last.read);
  show(i);
  await commit({ kind: "status", citekey: last.a.citekey, title: last.a.title, read: last.read });
}

function openPdf(): void {
  const a = rows[at];
  if (a?.pdf_path) void import("../reader").then((r) => r.openPaper(a));
}

function openNote(): void {
  const a = rows[at];
  if (a && online()) void import("../notepopup").then((p) => p.openNotePopup(a));
}

function onKey(e: KeyboardEvent): void {
  if (!isOpen() || !$("viewer").hidden || document.querySelector("dialog[open]") || document.body.classList.contains("nav-open")) return;
  if ((e.target as HTMLElement).closest("input, textarea, select, .cm-editor")) return;
  const undoKey = e.key.toLowerCase() === "z" && !e.shiftKey && !e.altKey;
  if ((e.ctrlKey || e.metaKey || e.altKey) && !undoKey) return;
  const n = Number(e.key);
  if (e.key !== " " && Number.isInteger(n) && n >= 1 && n <= statuses.length) {
    // Held down, a key would go through many papers.
    if (!e.repeat) void choose(statuses[n - 1].read);
  } else if (undoKey) {
    if (!e.repeat) void goBack();
  } else if (e.key === "ArrowDown" || e.key === "ArrowRight" || e.key === "j") {
    if (at < rows.length - 1) show(at + 1);
    else next();
  } else if (e.key === "ArrowUp" || e.key === "ArrowLeft" || e.key === "k") {
    if (at > 0) show(at - 1);
  } else if (e.key === "Escape") close();
  else return;
  e.preventDefault();
  e.stopPropagation();
}

// ---------- Page 1, or the abstract ----------

/** Pages drawn, the last ones used at the end. */
const pages = new Map<string, Promise<HTMLCanvasElement>>();
const KEEP = 6;
/** The paper whose page is on screen. */
let shownFor = "";

function pageOne(path: string): Promise<HTMLCanvasElement> {
  let p = pages.get(path);
  if (p) pages.delete(path);
  else {
    p = import("../viewer")
      // Not kept on the device: it would push out the PDFs being read.
      .then((v) => v.loadBytes(path, false))
      .then(({ bytes }) =>
        withPdf(bytes, async (doc) => {
          const page = await doc.getPage(1);
          const width = Math.min(1600, Math.min(900, $("screen-page").clientWidth) * (window.devicePixelRatio || 1));
          const viewport = page.getViewport({ scale: width / page.getViewport({ scale: 1 }).width });
          const canvas = document.createElement("canvas");
          canvas.width = Math.floor(viewport.width);
          canvas.height = Math.floor(viewport.height);
          await page.render({ canvas, viewport }).promise;
          return canvas;
        }),
      );
    p.catch(() => pages.delete(path));
  }
  pages.set(path, p);
  for (const old of [...pages.keys()].slice(0, Math.max(0, pages.size - KEEP))) pages.delete(old);
  return p;
}

async function abstractOf(a: Article): Promise<string> {
  const id = `abstract:${a.citekey}`;
  const kept = await get<string>(id);
  if (kept) return kept;
  const text = await findAbstract(a.title);
  if (text) await set(id, text);
  return text;
}

async function drawPage(a: Article | undefined): Promise<void> {
  const box = $("screen-page");
  const mine = a ? key(a) : "";
  if (a && shownFor === mine) return;
  shownFor = mine;
  const current = () => isOpen() && shownFor === mine;
  box.scrollTop = 0;
  box.classList.toggle("plain", !a?.pdf_path);
  if (!a) {
    box.innerHTML = `<div class="screen-text"><h3>${total ? "All done" : "No papers to screen"}</h3><p>${
      total ? "Every paper of this search has a status." : "No paper of this search has this status. Change the search or the filters, then come back."
    }</p></div>`;
    return;
  }
  if (a.pdf_path) {
    const wait = window.setTimeout(() => current() && (box.innerHTML = `<p class="muted center">Loading page 1…</p>`), 150);
    try {
      const canvas = await pageOne(a.pdf_path);
      if (current()) box.replaceChildren(canvas);
    } catch (err) {
      if (current()) box.innerHTML = `<p class="muted center">Could not open the PDF: ${esc((err as Error).message)}</p>`;
    } finally {
      window.clearTimeout(wait);
    }
  } else {
    const links = [a.pdf_link && `<a href="${esc(a.pdf_link)}" target="_blank" rel="noopener">Online PDF</a>`, a.link && `<a href="${esc(a.link)}" target="_blank" rel="noopener">Paper page</a>`].filter(Boolean).join(" ");
    const draw = (text: string) => (box.innerHTML = `<div class="screen-text"><p class="muted">No PDF in your library. ${links}</p><h3>Abstract</h3>${text}</div>`);
    draw(`<p class="muted">Looking for it…</p>`);
    // Passing over a paper quickly doesn't ask for its abstract.
    await new Promise((r) => setTimeout(r, 250));
    if (!current()) return;
    const text = await abstractOf(a).catch(() => null);
    if (!current()) return;
    draw(text ? `<p>${esc(text)}</p><p class="muted small">From OpenAlex</p>` : `<p class="muted">${text === null ? "OpenAlex could not be reached." : "Not found on OpenAlex."}</p>`);
  }
  // Have the next ones ready.
  if (current())
    for (const b of rows.slice(at + 1).filter((r) => r.pdf_path && !done.has(key(r))).slice(0, 2)) void pageOne(b.pdf_path!).catch(() => undefined);
}
