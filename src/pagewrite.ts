// Writing on the pages of a PDF: typed notes, and handwriting with a pen, the mouse or a finger.
// Both are saved like highlights (annotations.ts); the PDF itself is not changed.

import { boxOf, isInk, isNote, pathOf, pathsHtml, strokesOf, thin, UNIT, type Stroke } from "./annotations";
import { $, commit, esc, lib } from "./app";
import { adopted, type Shown } from "./carry";
import type { Article, Highlight } from "./db";
import { nearby } from "./nearby";
import { COLORS } from "./notepanel";
import * as viewer from "./viewer";

/** What the reader tells about the PDF on screen. */
export interface Host {
  paper: () => Article | null;
  /** The annotations to show on a page: the app's, and those of the file. */
  on: (page: number) => Shown[];
  /** One was saved here, or deleted (null). */
  changed: (id: string, h: Highlight | null) => void;
  /** Comments typed in the panel are saved before they are shown here. */
  before: () => void;
}
let host: Host;

const pages = $("viewer-pages");
const PENS = { black: "#2e3440", blue: "#1c5fb0", red: "#c92a2a", green: "#2b8a3e" };
const WIDTHS = { Thin: 14, Medium: 26, Thick: 50 };

let mode: "note" | "pen" | null = null;
let tool: "pen" | "eraser" = "pen";
let pen = { colour: PENS.black, width: WIDTHS.Medium };
/** Whether a finger writes. Once a pen was used, fingers scroll. */
let finger = true;
try {
  pen = { ...pen, ...JSON.parse(localStorage.getItem("pen") ?? "{}") };
  finger = localStorage.getItem("pen-finger") !== "no";
} catch {
  // Private browsing: the choices are not remembered.
}
function remember(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // As above.
  }
}

const pageOf = (target: EventTarget | null) => (target as Element | null)?.closest?.<HTMLElement>("#viewer-pages .page") ?? null;
const pageAt = (n: number) => pages.querySelector<HTMLElement>(`.page[data-page="${n}"]`);
const number = (div: HTMLElement) => Number(div.dataset.page);
const clamp = (v: number) => Math.min(1, Math.max(0, v));

// ---------- The bar ----------

const bar = document.createElement("div");
bar.id = "write-bar";
bar.hidden = true;
bar.setAttribute("role", "toolbar");
bar.setAttribute("aria-label", "Write on the page");
pages.before(bar);

function showBar() {
  bar.hidden = !mode;
  // In the middle of the pages, not over the note beside them.
  bar.style.left = `${pages.offsetLeft + pages.offsetWidth / 2}px`;
  bar.style.maxWidth = `${pages.offsetWidth - 16}px`;
  pages.classList.toggle("noting", mode === "note");
  pages.classList.toggle("inking", mode === "pen");
  $("viewer-write").setAttribute("aria-pressed", String(mode === "note"));
  $("viewer-pen").setAttribute("aria-pressed", String(mode === "pen"));
  if (mode === "note") bar.innerHTML = `<span>Click where the note goes</span><button class="ghost small" data-do="done">Cancel</button>`;
  if (mode !== "pen") return;
  const on = (yes: boolean) => `aria-pressed="${yes}"`;
  bar.innerHTML = `
    ${Object.entries(PENS)
      .map(([name, c]) => `<button class="pen-colour" data-colour="${c}" ${on(tool === "pen" && pen.colour === c)} title="${name}" aria-label="${name}" style="--c:${c}"></button>`)
      .join("")}
    ${Object.entries(WIDTHS)
      .map(([name, w]) => `<button class="ghost small pen-width" data-width="${w}" ${on(pen.width === w)} title="${name}" aria-label="${name}"><i style="height:${Math.max(2, w / 9)}px"></i></button>`)
      .join("")}
    <button class="ghost small" data-do="eraser" ${on(tool === "eraser")}>Eraser</button>
    <button class="ghost small" data-do="undo" ${past.length ? "" : "disabled"}>Undo</button>
    ${navigator.maxTouchPoints ? `<button class="ghost small" data-do="finger" ${on(finger)} title="Whether a finger writes or scrolls">Finger writes</button>` : ""}
    <button class="small" data-do="done">Done</button>`;
}

bar.addEventListener("click", (e) => {
  const b = (e.target as HTMLElement).closest("button");
  if (!b) return;
  if (b.dataset.colour) [pen.colour, tool] = [b.dataset.colour, "pen"];
  if (b.dataset.width) [pen.width, tool] = [Number(b.dataset.width), "pen"];
  if (b.dataset.colour || b.dataset.width) remember("pen", JSON.stringify(pen));
  if (b.dataset.do === "eraser") tool = tool === "eraser" ? "pen" : "eraser";
  if (b.dataset.do === "undo") undo();
  if (b.dataset.do === "finger") setFinger(!finger);
  if (b.dataset.do === "done") return setMode(null);
  showBar();
});

function setFinger(on: boolean) {
  finger = on;
  remember("pen-finger", on ? "yes" : "no");
}

function setMode(to: typeof mode) {
  if (mode === "pen" && to !== "pen") {
    dropStroke();
    flush();
    past = [];
  }
  closeCard();
  mode = viewer.currentDoc() ? to : null;
  tool = "pen";
  // On a phone the panel covers the page.
  if (mode && window.innerWidth <= 900) document.body.classList.remove("panel-open");
  window.getSelection()?.removeAllRanges();
  showBar();
}

$("viewer-write").onclick = () => setMode(mode === "note" ? null : "note");
$("viewer-pen").onclick = () => setMode(mode === "pen" ? null : "pen");

// Before the viewer, which leaves the PDF.
document.addEventListener(
  "keydown",
  (e) => {
    if ($("viewer").hidden || document.querySelector("dialog[open]")) return;
    if (e.key === "Escape" && (card || mode)) {
      e.preventDefault();
      e.stopPropagation();
      card ? closeCard() : setMode(null);
    }
    if (mode === "pen" && (e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "z" && !(e.target as Element).closest("input, textarea, [contenteditable]")) {
      e.preventDefault();
      undo();
      showBar();
    }
  },
  true,
);

// ---------- Painting ----------

/** Handwriting not saved yet, by id. An empty one was erased. */
const unsaved = new Map<string, Highlight>();

const inkOn = (n: number): Shown[] => {
  const saved = host.on(n).filter((h) => isInk(h) && !unsaved.has(h.id));
  return [...saved, ...[...unsaved.values()].filter((h) => h.page === n)];
};

/** Draw the notes and the handwriting of a page. */
export function paint(div: HTMLElement): void {
  const n = number(div);
  paintInk(div);
  let layer = div.querySelector<HTMLElement>(".pins");
  if (!layer) {
    layer = document.createElement("div");
    layer.className = "pins";
    div.append(layer);
  }
  layer.innerHTML = host
    .on(n)
    .filter((h) => isNote(h) && !(h.fromPdf && h.drawn))
    .map((h) => `<button class="pin" data-id="${esc(h.id)}" style="left:${h.rects[0].x * 100}%;top:${h.rects[0].y * 100}%;background:${esc(COLORS[h.color] ?? h.color)}" title="${esc(h.comment)}" aria-label="Note: ${esc(h.comment)}">${PIN}</button>`)
    .join("");
}
const PIN = `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 5h14v10h-8l-4 4v-4H5zM9 9h6M9 12h4"/></svg>`;

function paintInk(div: HTMLElement): SVGSVGElement {
  let svg = div.querySelector<SVGSVGElement>(":scope > .ink");
  if (!svg) {
    svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "ink");
    div.append(svg);
  }
  svg.setAttribute("viewBox", `0 0 ${UNIT} ${(UNIT * Number(div.dataset.h)) / Number(div.dataset.w)}`);
  // What the file holds is already on the page.
  svg.innerHTML = inkOn(number(div))
    .filter((h) => !h.fromPdf)
    .map((h) => pathsHtml(strokesOf(h)))
    .join("");
  return svg;
}

// ---------- Writing by hand ----------

/** The state before each stroke, to undo it. `was` is null when there was no handwriting on the page. */
let past: { id: string; page: number; was: Highlight | null }[] = [];
let stroke: { pointer: number; div: HTMLElement; box: DOMRect; points: number[]; path: SVGPathElement } | null = null;
let erasing: { pointer: number; done: boolean } | null = null;
let timer: number | undefined;

const writes = (e: PointerEvent) => (e.pointerType === "touch" ? finger && e.isPrimary : e.button === 0 || e.button === 5);

pages.addEventListener("pointerdown", (e) => {
  if (mode !== "pen") return;
  if (e.pointerType === "pen" && finger && navigator.maxTouchPoints && !localStorage.getItem("pen-finger")) {
    // A pen is there: the hand resting on the page must not write.
    setFinger(false);
    showBar();
  }
  // A second finger zooms.
  if (e.pointerType === "touch" && !e.isPrimary && stroke) dropStroke();
  const div = pageOf(e.target);
  if (!div || stroke || erasing || !writes(e)) return;
  e.preventDefault();
  pages.setPointerCapture(e.pointerId);
  if (tool === "eraser" || e.button === 5) {
    erasing = { pointer: e.pointerId, done: false };
    return eraseAt(e);
  }
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("stroke", pen.colour);
  path.setAttribute("stroke-width", String(pen.width));
  (div.querySelector<SVGSVGElement>(":scope > .ink") ?? paintInk(div)).append(path);
  stroke = { pointer: e.pointerId, div, box: div.getBoundingClientRect(), points: [], path };
  extend(e);
});

function extend(e: PointerEvent) {
  const { box, points, path } = stroke!;
  const unit = UNIT / box.width;
  const all = e.getCoalescedEvents?.() ?? [];
  for (const c of all.length ? all : [e]) {
    const x = Math.min(box.width, Math.max(0, c.clientX - box.left)) * unit;
    const y = Math.min(box.height, Math.max(0, c.clientY - box.top)) * unit;
    if (points.length && Math.hypot(x - points[points.length - 2], y - points[points.length - 1]) < 3) continue;
    points.push(x, y);
  }
  path.setAttribute("d", pathOf(points));
}

pages.addEventListener("pointermove", (e) => {
  if (stroke?.pointer === e.pointerId) extend(e);
  if (erasing?.pointer === e.pointerId) eraseAt(e);
});

pages.addEventListener("pointerup", (e) => {
  if (erasing?.pointer === e.pointerId) erasing = null;
  if (stroke?.pointer !== e.pointerId) return;
  const { div, points } = stroke;
  stroke = null;
  const before = inkOn(number(div)).find((h) => !h.fromPdf);
  const h = before ?? blank(number(div));
  if (!h) return;
  change(h, before ?? null, [...strokesOf(h), { c: pen.colour, w: pen.width, p: thin(points) }]);
});

pages.addEventListener("pointercancel", (e) => {
  if (erasing?.pointer === e.pointerId) erasing = null;
  if (stroke?.pointer === e.pointerId) dropStroke();
});

function dropStroke() {
  stroke?.path.remove();
  stroke = null;
}

// The page doesn't scroll under the pen. On iPad it would, whatever touch-action says, unless the touch is stopped.
for (const type of ["touchstart", "touchmove"] as const)
  pages.addEventListener(type, (e) => (stroke || erasing) && e.touches.length === 1 && e.cancelable && e.preventDefault(), { passive: false });

function blank(page: number): Highlight | null {
  const a = host.paper();
  const pdf = viewer.currentDoc()?.fingerprints[0];
  return a && { id: crypto.randomUUID(), citekey: a.citekey, title: a.title, page, rects: [], text: "", color: pen.colour, comment: "", created: new Date().toISOString(), pdf, type: "ink", data: "" };
}

/** Give handwriting other strokes. It is saved after a moment. */
function change(h: Shown, was: Highlight | null, strokes: Stroke[]) {
  past.push({ id: h.id, page: h.page, was: was && { ...adopted(was) } });
  put({ ...adopted(h), data: JSON.stringify(strokes) });
  showBar();
}

function put(h: Highlight) {
  const div = pageAt(h.page);
  const strokes = strokesOf(h);
  if (strokes.length) {
    const b = boxOf(strokes);
    const height = div ? Number(div.dataset.h) / Number(div.dataset.w) : 1.3;
    h.rects = [{ x: b.x / UNIT, y: b.y / UNIT / height, w: b.w / UNIT, h: b.h / UNIT / height }];
  }
  const doc = viewer.currentDoc();
  if (strokes.length && !h.text && doc)
    void nearby(doc, h.page, h.rects[0].x, h.rects[0].y).then((text) => {
      const now = unsaved.get(h.id);
      if (now && !now.text) now.text = text;
    });
  unsaved.set(h.id, h);
  if (div) paintInk(div);
  window.clearTimeout(timer);
  timer = window.setTimeout(flush, 1200);
}

function undo() {
  const last = past.pop();
  if (!last) return;
  const now = inkOn(last.page).find((h) => h.id === last.id);
  if (last.was) put({ ...last.was });
  else if (now) put({ ...adopted(now), data: "" });
}

/** Save the handwriting now. */
function flush() {
  window.clearTimeout(timer);
  if (!unsaved.size) return;
  host.before();
  const all = [...unsaved.values()];
  unsaved.clear();
  for (const h of all) {
    const saved = lib().highlights(h.citekey, h.title).find((x) => x.id === h.id);
    // Its comment may have been typed in the panel since.
    if (saved) h.comment = saved.comment;
    const keep = strokesOf(h).length > 0;
    if (keep) void commit({ kind: "highlight", highlight: h });
    // Also when it was only in the file.
    else void commit({ kind: "highlight-delete", id: h.id });
    host.changed(h.id, keep ? h : null);
  }
}

const REACH = 90;

/** Take away the strokes under the pointer. */
function eraseAt(e: PointerEvent) {
  const div = pageOf(document.elementFromPoint(e.clientX, e.clientY));
  if (!div) return;
  const box = div.getBoundingClientRect();
  const unit = UNIT / box.width;
  const [x, y] = [(e.clientX - box.left) * unit, (e.clientY - box.top) * unit];
  const near = ({ p, w }: Stroke) => {
    for (let i = 0; i < p.length; i += 2) {
      const [ax, ay] = [p[i], p[i + 1]];
      const [bx, by] = i + 3 < p.length ? [p[i + 2], p[i + 3]] : [ax, ay];
      const length = (bx - ax) ** 2 + (by - ay) ** 2;
      const t = length ? clamp(((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / length) : 0;
      if (Math.hypot(ax + t * (bx - ax) - x, ay + t * (by - ay) - y) < REACH + w / 2) return true;
    }
    return false;
  };
  for (const h of inkOn(number(div))) {
    const strokes = strokesOf(h);
    const left = strokes.filter((s) => !near(s));
    if (left.length === strokes.length) continue;
    change(h, h, left);
    // It is on the page itself until it is saved.
    if (h.fromPdf) flush();
  }
}

// ---------- Typed notes ----------

let card: { box: HTMLElement; h: Highlight; isNew: boolean; timer?: number } | null = null;

pages.addEventListener("click", (e) => {
  if (mode !== "note") return;
  const div = pageOf(e.target);
  const a = host.paper();
  if (!div || !a || (e.target as Element).closest(".pin, .pin-card")) return;
  const r = div.getBoundingClientRect();
  const at = { x: clamp((e.clientX - r.left) / r.width), y: clamp((e.clientY - r.top) / r.height), w: 0, h: 0 };
  setMode(null);
  const h: Highlight = {
    id: crypto.randomUUID(),
    citekey: a.citekey,
    title: a.title,
    page: number(div),
    rects: [at],
    text: "",
    color: "yellow",
    comment: "",
    created: new Date().toISOString(),
    pdf: viewer.currentDoc()?.fingerprints[0],
    type: "note",
  };
  openCard(div, h, true);
  void locate(h);
});

/** Find what the note is next to, and save that if the note was saved meanwhile. */
async function locate(h: Highlight): Promise<void> {
  const doc = viewer.currentDoc();
  if (!doc) return;
  const { x, y } = h.rects[0];
  const text = await nearby(doc, h.page, x, y);
  if (h.rects[0].x !== x || h.rects[0].y !== y || h.text === text) return;
  h.text = text;
  const saved = lib().highlights(h.citekey, h.title).find((s) => s.id === h.id);
  if (saved) await saveNote({ ...saved, text });
}

async function saveNote(h: Highlight): Promise<void> {
  const own = adopted(h);
  void commit({ kind: "highlight", highlight: own });
  host.changed(own.id, own);
  const div = pageAt(own.page);
  if (div) paint(div);
}

function openCard(div: HTMLElement, h: Highlight, isNew: boolean) {
  closeCard();
  const box = document.createElement("div");
  box.className = "pin-card";
  box.innerHTML = `<textarea aria-label="Note" placeholder="Write a note…"></textarea>
    <div class="row"><button class="link danger" data-do="delete">Delete</button><button class="small" data-do="done">Done</button></div>`;
  div.append(box);
  const text = box.querySelector("textarea")!;
  text.value = h.comment;
  const { x, y } = h.rects[0];
  // Next to the marker, inside the page.
  box.style.left = `${Math.max(4, Math.min(x * div.offsetWidth + 14, div.offsetWidth - box.offsetWidth - 4))}px`;
  box.style.top = `${Math.max(4, Math.min(y * div.offsetHeight + 14, div.offsetHeight - box.offsetHeight - 4))}px`;
  const mine = (card = { box, h, isNew, timer: undefined as number | undefined });
  text.oninput = () => {
    window.clearTimeout(mine.timer);
    mine.timer = window.setTimeout(saveCard, 1500);
  };
  box.onclick = (e) => {
    const act = (e.target as HTMLElement).dataset.do;
    if (act === "done") closeCard();
    if (act === "delete") {
      window.clearTimeout(mine.timer);
      box.remove();
      card = null;
      if (mine.isNew) return;
      void commit({ kind: "highlight-delete", id: h.id });
      host.changed(h.id, null);
      paint(div);
    }
  };
  text.focus({ preventScroll: true });
  text.setSelectionRange(text.value.length, text.value.length);
}

function saveCard() {
  if (!card) return;
  const { box, h } = card;
  window.clearTimeout(card.timer);
  const comment = box.querySelector("textarea")!.value.trim();
  // A new note without text is none.
  if (comment === h.comment || (!comment && card.isNew)) return;
  h.comment = comment;
  card.isNew = false;
  void saveNote(h);
}

function closeCard() {
  saveCard();
  card?.box.remove();
  card = null;
}

document.addEventListener("pointerdown", (e) => {
  if (card && !card.box.contains(e.target as Node)) closeCard();
});

/** Move a note by dragging its marker; a click opens it. */
pages.addEventListener("pointerdown", (e) => {
  const pin = (e.target as Element).closest<HTMLElement>(".pin");
  const div = pageOf(pin);
  if (!pin || !div || mode === "pen" || e.button) return;
  host.before();
  const h = host.on(number(div)).find((x) => x.id === pin.dataset.id);
  if (!h) return;
  e.preventDefault();
  pin.setPointerCapture(e.pointerId);
  const from = [e.clientX, e.clientY];
  const box = div.getBoundingClientRect();
  let at: Highlight["rects"][number] | null = null;
  pin.onpointermove = (m) => {
    if (!at && Math.hypot(m.clientX - from[0], m.clientY - from[1]) < 6) return;
    at = { x: clamp(h.rects[0].x + (m.clientX - from[0]) / box.width), y: clamp(h.rects[0].y + (m.clientY - from[1]) / box.height), w: 0, h: 0 };
    pin.style.left = `${at.x * 100}%`;
    pin.style.top = `${at.y * 100}%`;
  };
  pin.onpointercancel = () => paint(div);
  pin.onpointerup = () => {
    pin.onpointermove = pin.onpointerup = null;
    const own = adopted(h);
    if (!at) return openCard(div, own, false);
    own.rects = [at];
    void saveNote(own);
    void locate(own);
  };
});
// With the keyboard: a pointer opens it above.
pages.addEventListener("click", (e) => {
  const pin = (e.target as Element).closest<HTMLElement>(".pin");
  const div = pageOf(pin);
  if (!pin || !div || e.detail) return;
  host.before();
  const h = host.on(number(div)).find((x) => x.id === pin.dataset.id);
  if (h) openCard(div, adopted(h), false);
});

/** Save everything and stop writing: the PDF is going away. */
export function stop(): void {
  setMode(null);
}

/** Save what isn't yet, and go on. */
export function save(): void {
  saveCard();
  flush();
}

export function initWriting(h: Host): void {
  host = h;
  new ResizeObserver(() => mode && showBar()).observe(pages);
}
