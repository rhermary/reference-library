// What stands around an open map: the papers of its project on the left, and the note of a paper on
// the right. On a phone, the map as an outline, the map itself and the papers are three tabs.

import { $, app, commit, esc, lib } from "./app";
import { byPlace, papersOf, type Canvas } from "./canvas";
import { citeLabel } from "./cite";
import { TO_READ, type Article } from "./db";
import { clickedCite } from "./markdown";
import { outlineHtml } from "./mapoutline";
import { NotePanel, type Shown } from "./notepanel";
import { openCited, openNotePopup } from "./notepopup";
import { shortVenue } from "./venues";

/** What the map offers (maps.ts). */
export interface MapHost {
  canvas(): Canvas;
  /** The project the map belongs to. */
  project(): string | null;
  /** Put a paper on the map, at a point of the screen or where there is room. */
  add(a: Article, at?: { x: number; y: number }): void;
  /** Bring a paper of the map into view. */
  show(a: Article): void;
}

let host: MapHost;
/** The note is next to the map when there is room for it, and a pop-up otherwise. */
const wide = window.matchMedia("(min-width: 1100px)");
const MAX_ROWS = 100;

export function initWorkspace(h: MapHost): void {
  host = h;
  $("maps-modes").onclick = (e) => {
    const mode = (e.target as HTMLElement).closest<HTMLElement>("[data-mode]")?.dataset.mode;
    if (mode) setMode(mode);
  };
  $("map-papers-btn").onclick = () => {
    const hidden = $("maps").classList.toggle("papers-hidden");
    $("map-papers-btn").setAttribute("aria-pressed", String(!hidden));
  };
  $<HTMLInputElement>("map-papers-q").oninput = drawPapers;
  $("map-papers").addEventListener("click", onRow);
  $("map-papers").addEventListener("pointerdown", startDrag);
  $("map-outline").onclick = (e) => {
    const t = e.target as HTMLElement;
    const key = clickedCite(t);
    if (key) {
      e.preventDefault();
      return void openCited(key);
    }
    const a = lib().byCitekey(t.closest<HTMLElement>("[data-paper]")?.dataset.paper ?? "");
    if (a) void openNote(a);
  };
}

/** Get ready for another map. */
export function resetWorkspace(): void {
  $<HTMLInputElement>("map-papers-q").value = "";
  $("map-papers-lists").scrollTop = 0;
  $("map-outline").scrollTop = 0;
  void closeNote();
}

export function setMode(mode: string): void {
  $("maps").dataset.mode = mode;
  $("maps-modes")
    .querySelectorAll<HTMLElement>("[data-mode]")
    .forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === mode)));
}

/** Draw the papers, the outline and the status of the open note again. */
export function drawAround(): void {
  drawPapers();
  $("map-outline").innerHTML = outlineHtml(host.canvas());
  if (note.paper) drawStatus(note.paper);
}

// ---------- The papers ----------

const row = (a: Article, add: boolean) => `<li class="status-card" data-status="${a.read}" data-key="${esc(a.citekey)}">
  <button class="paper"><span class="title" title="${esc(a.title)}">${esc(a.title)}</span><span class="meta">${esc([shortVenue(a.venue), a.year].filter(Boolean).join(" ") || a.citekey)}</span></button>
  ${add ? `<button class="small ghost" data-add title="Put on the map" aria-label="Put on the map">+</button>` : ""}</li>`;

/** Papers to read first, and the ones set aside last. */
const rank = (a: Article) => (a.read === TO_READ ? 0 : a.read === 3 || a.read === 4 ? 2 : 1);

function drawPapers(): void {
  const text = $<HTMLInputElement>("map-papers-q").value.trim();
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  const project = host.project();
  const on = new Map<string, Article>();
  for (const n of [...host.canvas().nodes].sort(byPlace)) for (const a of papersOf(n)) on.set(a.citekey, a);
  const shown = [...on.values()].filter((a) => words.every((w) => `${a.title} ${a.authors} ${a.citekey} ${a.venue}`.toLowerCase().includes(w)));
  // Without a project, what isn't on the map is the whole library: only search it.
  const off = (project || text ? lib().search({ project, text, limit: 2000 }) : []).filter((a) => !on.has(a.citekey)).sort((a, b) => rank(a) - rank(b));
  $("map-papers-lists").innerHTML = `
    <h3>${project ? "Not on this map" : "In the library"} <span class="n">${off.length || ""}</span></h3>
    ${
      off.length
        ? `<p class="muted small drag-hint">Drag a paper onto the map</p><ul>${off.slice(0, MAX_ROWS).map((a) => row(a, true)).join("")}</ul>${off.length > MAX_ROWS ? `<p class="muted small">…and ${(off.length - MAX_ROWS).toLocaleString()} more. Search to find them.</p>` : ""}`
        : `<p class="muted small">${text ? "No other paper matches." : project ? "Every paper of the project is on the map." : "This map has no project. Search to find papers."}</p>`
    }
    <h3>On this map <span class="n">${shown.length || ""}</span></h3>
    ${shown.length ? `<ul>${shown.map((a) => row(a, false)).join("")}</ul>` : `<p class="muted small">${on.size ? "No paper matches." : "No papers yet."}</p>`}`;
  const list = $("map-list-btn");
  list.hidden = !project;
  list.dataset.project = project ?? "";
}

/** Set after a drag, whose click must not open the note. */
let dragged = false;

function onRow(e: Event): void {
  const t = e.target as HTMLElement;
  const a = lib().byCitekey(t.closest<HTMLElement>("[data-key]")?.dataset.key ?? "");
  if (!a || dragged) return;
  if (t.closest("[data-add]")) return host.add(a);
  host.show(a);
  void openNote(a);
}

/** Drag a paper onto the map. By touch, moving up or down scrolls the list instead (touch-action). */
function startDrag(e: PointerEvent): void {
  dragged = false;
  const li = (e.target as HTMLElement).closest<HTMLElement>("li[data-key]");
  if (!li?.querySelector("[data-add]") || (e.target as Element).closest("[data-add]") || e.button > 0) return;
  const a = lib().byCitekey(li.dataset.key!);
  if (!a) return;
  let ghost: HTMLElement | null = null;
  const over = (ev: PointerEvent) => !!document.elementFromPoint(ev.clientX, ev.clientY)?.closest("#map-stage");
  const move = (ev: PointerEvent) => {
    if (ev.pointerId !== e.pointerId) return;
    if (!ghost) {
      if (Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 6) return;
      ghost = document.createElement("div");
      ghost.className = "status-card drag-ghost";
      ghost.dataset.status = String(a.read);
      ghost.textContent = a.title;
      document.body.appendChild(ghost);
      dragged = true;
    }
    ghost.style.transform = `translate(${ev.clientX}px,${ev.clientY}px) translate(-50%,-50%)`;
    ghost.classList.toggle("over", over(ev));
  };
  const end = (ev: PointerEvent) => {
    if (ev.pointerId !== e.pointerId) return;
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", end);
    window.removeEventListener("pointercancel", end);
    if (!ghost) return;
    const drop = ev.type === "pointerup" && over(ev);
    ghost.remove();
    if (drop) host.add(a, { x: ev.clientX, y: ev.clientY });
  };
  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", end);
  window.addEventListener("pointercancel", end);
}

// ---------- The note ----------

const aside = $("map-note");
aside.innerHTML = `
  <header>
    <div class="heading"><h2></h2><p class="muted small"></p></div>
    <button class="ghost small" data-close aria-label="Close the note">✕</button>
  </header>
  <div class="row"><button data-pdf>Open PDF</button><select data-status aria-label="Reading status"></select></div>
  <div class="note-panel"></div>`;
const part = <T extends HTMLElement>(sel: string) => aside.querySelector<T>(sel)!;

const note = new NotePanel(part(".note-panel"), {
  onCite: (key) => void openCited(key),
  onGo: (h) => void openPdf(h),
  startInPreview: true,
  behind: true,
});

/** Show a paper's note: next to the map, or in the pop-up when there is no room. */
export async function openNote(a: Article, show = true): Promise<void> {
  if (!wide.matches) return openNotePopup(a);
  if (!aside.hidden && note.paper?.citekey === a.citekey) return;
  aside.hidden = false;
  part("h2").textContent = a.title;
  part(".heading p").textContent = [citeLabel(a).replace(/, \d+$/, ""), [shortVenue(a.venue), a.year].filter(Boolean).join(" ")].filter(Boolean).join(" · ");
  part("[data-pdf]").hidden = !a.pdf_path;
  drawStatus(a);
  if (show) host.show(a);
  await note.open(a);
}

/** The paper whose note is next to the map. */
export const notePaper = (): Article | null => (aside.hidden ? null : note.paper);

export async function closeNote(): Promise<void> {
  if (aside.hidden) return;
  aside.hidden = true;
  await note.close();
}

function drawStatus(a: Article): void {
  const { read } = lib().get(a.citekey, a.title) ?? a;
  part("[data-status]").innerHTML = lib()
    .statuses()
    .map((s) => `<option value="${s.read}" ${s.read === read ? "selected" : ""}>${esc(s.meaning)}</option>`)
    .join("");
}

async function openPdf(at?: Shown): Promise<void> {
  const a = note.paper;
  if (!a?.pdf_path) return;
  const reader = await import("./reader");
  await reader.openPaper(lib().get(a.citekey, a.title) ?? a, { at });
}

part("[data-pdf]").onclick = () => void openPdf();
part("[data-close]").onclick = () => void closeNote();
part("[data-status]").onchange = async () => {
  const a = note.paper;
  if (!a) return;
  await commit({ kind: "status", citekey: a.citekey, title: a.title, read: Number(part<HTMLSelectElement>("[data-status]").value) });
  app.refresh();
  app.redrawMap();
};
// The window became too narrow for three columns.
wide.addEventListener("change", () => {
  if (!wide.matches) void closeNote();
});
