// Reading a paper: the PDF on the left, its note and highlights on the right.
//
// - Select text in the PDF, pick a colour: a highlight is saved in the database.
// - Highlights already in the PDF (made in Adobe, Preview…) are shown too.
// - A paper can have several PDFs. The official one opens first, and gets a copy of the
//   highlights made on the others (carry.ts).
// - The note and the list of highlights are in notepanel.ts.

import { $, app, commit, esc, lib, online } from "./app";
import { set } from "./cache";
import { carryOver, copyId, readVersion, untouched, saveCopies, type Loaded, type VersionText } from "./carry";
import { isMarkup, isNote } from "./annotations";
import { READ, SEP, TO_READ, type Article, type Highlight } from "./db";
import { mapFile, sameFolder } from "./mapfiles";
import { placesOf } from "./mapindex";
import { COLORS, NotePanel, type Shown } from "./notepanel";
import { openCited, popupHooks } from "./notepopup";
import { mergeRects } from "./passages";
import { initWriting, paint as paintWriting, save as saveWriting, stop as stopWriting } from "./pagewrite";
import { listVersions, mainVersion, type Version } from "./pdf";
import { withPdf } from "./pdfsource";
import { makeOfficial } from "./scratch";
import { readNext } from "./readnext";
import { allMaps } from "./views/nav";
import { isScratchKey } from "./scratchnotes";
import * as tabs from "./tabs";
import * as viewer from "./viewer";

let paper: Article | null = null;

const panel = new NotePanel($("reader-panel"), {
  onCite: (key) => void openCited(key),
  onGo: (h) => void go(h),
  onPlace: (h) => void startPlacing(h),
  onHighlights: () => repaint(),
});

// The pop-up may show the same note: save ours first, and pick up its changes after.
popupHooks.before = () => panel.flush();
popupHooks.after = () => void panel.reload().then(() => (paper ? sync() : undefined));

// ---------- Opening and closing ----------

/** The PDFs of the paper, the one that opens first at the start, and the one on screen. */
let versions: Version[] = [];
let shown: Version | null = null;
/** What was read from them, by path. */
let read = new Map<string, VersionText>();
/** The path of the PDF each highlight made in the app is on. */
let place = new Map<string, string>();
/** Goes up when a paper is opened or closed: work for the previous one then stops. */
let session = 0;

/** A paper in a tab that isn't the one on screen. Its PDF doesn't have to be read again. */
interface Kept {
  paper: Article;
  versions: Version[];
  shown: Version;
  read: Map<string, VersionText>;
  place: Map<string, string>;
  openedAt: number;
  jumped: boolean;
  recorded: number;
  panel: boolean;
  pdf: viewer.Aside;
}
/** The last ones only, for the memory. The others are opened again where they were left. */
const MAX_KEPT = 3;
const kept = new Map<string, Kept>();

/** Nothing is read any more. */
function reset(): void {
  stopWriting();
  void panel.close();
  paper = null;
  session++;
  versions = [];
  shown = null;
  read = new Map();
  place = new Map();
  stopPlacing();
  showVersions();
  hideToolbar();
  $("viewer-reading").hidden = true;
  $("viewer-add").hidden = true;
  document.body.classList.remove("panel-open");
}

function savePlace(): void {
  const at = viewer.place();
  if (at && paper && shown && shown.path === versions[0]?.path) tabs.setPlace(tabs.paperTab(paper).id, at);
}

/** Put the paper aside: its tab stays open. */
function leave(): void {
  if (!paper) return;
  const { id } = tabs.paperTab(paper);
  savePlace();
  remember();
  const state = { paper, versions, shown, read, place, openedAt, jumped, recorded, panel: document.body.classList.contains("panel-open") };
  const pdf = viewer.putAside();
  if (pdf && state.shown) kept.set(id, { ...state, shown: state.shown, pdf });
  for (const old of [...kept.keys()].slice(0, -MAX_KEPT)) forget(old);
  reset();
}

function forget(id: string): void {
  const k = kept.get(id);
  if (k) viewer.drop(k.pdf);
  kept.delete(id);
}

app.leavePaper = leave;
app.closePaper = (id) => {
  if (paper && tabs.paperTab(paper).id === id) viewer.closeViewer();
  forget(id);
};
viewer.hooks.leave = tabs.toUnder;

/** Show a paper that was put aside. */
async function comeBack(a: Article, k: Kept, at?: Shown): Promise<void> {
  paper = a;
  session++;
  ({ versions, shown, read, place, openedAt, jumped, recorded } = k);
  document.body.classList.toggle("panel-open", k.panel);
  void panel.open(a);
  showReading(a);
  void showPlaces(a);
  showVersions();
  viewer.takeBack(k.pdf, a.title);
  if (at) await go(at);
  await sync();
}

interface OpenOptions {
  at?: Shown;
  bytes?: Uint8Array;
  /** In the present tab, in place of the paper that is there. */
  replace?: boolean;
  /** Even if it is open already: its PDF changed. */
  again?: boolean;
}

/** Open a paper in its tab, optionally at a highlight. `bytes` lets tests pass a PDF directly instead of loading it from OneDrive. */
export async function openPaper(a: Article, { at, bytes, replace, again }: OpenOptions = {}): Promise<void> {
  if (app.store?.checking) {
    // The page it was left at on another device, and the highlights made there, are about to arrive.
    await Promise.race([app.store.checking, new Promise((done) => setTimeout(done, 4000))]);
    a = lib().get(a.citekey, a.title) ?? a;
  }
  const tab = tabs.paperTab(a);
  if (paper && tabs.paperTab(paper).id === tab.id && !again && !bytes) return at ? go(at) : undefined;
  if (paper) replace || again ? viewer.closeViewer() : leave();
  tabs.opened(tab, replace);
  const before = kept.get(tab.id);
  if (before && !bytes && !again && before.paper.pdf_path === a.pdf_path) {
    kept.delete(tab.id);
    return comeBack(a, before, at);
  }
  forget(tab.id);
  const left = again ? undefined : tabs.placeOf(tab.id);
  paper = a;
  openedAt = Date.now();
  jumped = !!at;
  recorded = 0;
  const mine = ++session;
  versions = a.pdf_path || bytes ? [mainVersion(a)] : [];
  document.body.classList.toggle("panel-open", window.innerWidth > 900 || !a.pdf_path);
  void panel.open(a);
  showReading(a);
  void showPlaces(a);
  if (bytes) {
    shown = versions[0];
    viewer.showViewer(a.title);
    await viewer.showPdf(bytes);
    return sync();
  }
  if (!a.pdf_path) {
    viewer.showViewer(a.title);
    $("viewer-pages").innerHTML = `<p class="muted center">No PDF for this paper yet. You can still take notes.</p>`;
    return;
  }
  // A paper to review has one PDF. Without the list, the main one can still be read.
  const listing = a.note_path ? Promise.resolve(versions) : listVersions(a).catch(() => versions);
  if (versions[0].kind !== "official" || at?.elsewhere) {
    viewer.showViewer(a.title);
    $("viewer-pages").innerHTML = `<p class="muted center">Loading the PDF…</p>`;
    versions = await listing;
    if (mine !== session) return;
  }
  if (!(await show(versions.find((v) => v.label === at?.elsewhere) ?? versions[0]))) return;
  if (at) viewer.goTo(at.page, at.rects[0]?.y ?? 0);
  else if (left) viewer.setPlace(left);
  const list = await listing;
  if (mine !== session) return;
  versions = list;
  showVersions();
  await sync();
  // It was on another version and has just been copied.
  const copy = at && !at.elsewhere && mine === session && panel.highlights.find((h) => h.id !== at.id && h.id === copyId(at.id));
  if (copy) viewer.goTo(copy.page, copy.rects[0]?.y ?? 0);
}

/** Put one of the paper's PDFs on screen. False if the user moved on before it was ready. */
async function show(v: Version): Promise<boolean> {
  stopWriting();
  remember();
  shown = v;
  hideToolbar();
  showVersions();
  if (!(await viewer.openViewer(v.path, paper!.title))) return false;
  const left = isMain() ? lib().position(paper!.citekey, paper!.title) : undefined;
  if (left && left.page > 1) viewer.goTo(left.page, 0, "instant");
  return true;
}

// ---------- The page the paper was left at ----------

/** A paper only looked at for a moment isn't being read. */
const GLANCE = 30_000;
let openedAt = 0;
/** Opened at a highlight, not to continue reading. */
let jumped = false;
/** The page saved since the paper was opened. */
let recorded = 0;

export const thumbKey = (a: Article) => `thumb:${a.citekey}`;

/** Pages are counted in the PDF that opens first. Papers to review are not in the library. */
const isMain = () => !!paper && !paper.note_path && !!shown && shown.path === versions[0]?.path;

function remember(): void {
  const at = viewer.position();
  if (!at || !isMain()) return;
  const a = paper!;
  const before = lib().position(a.citekey, a.title);
  if (at.page === recorded) return;
  if (Date.now() - openedAt < GLANCE && (jumped || at.page === (before?.page ?? 1))) return;
  recorded = at.page;
  const picture = viewer.thumbnail(at.page);
  const saved = picture ? set(thumbKey(a), picture) : Promise.resolve();
  void commit({ kind: "position", citekey: a.citekey, title: a.title, ...at, opened: new Date().toISOString() });
  void saved.finally(() => app.todayChanged());
}

viewer.hooks.closing = remember;
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "hidden") return;
  savePlace();
  remember();
  saveWriting();
  void app.store?.save();
});

function showVersions() {
  const select = $<HTMLSelectElement>("viewer-version");
  select.hidden = versions.length < 2;
  select.innerHTML = versions.map((v, i) => `<option value="${i}">${esc(v.label.startsWith("arXiv") ? v.label : v.label[0].toUpperCase() + v.label.slice(1))}</option>`).join("");
  select.value = String(versions.findIndex((v) => v.path === shown?.path));
  $("viewer-official").hidden = !shown?.file || versions[0].kind === "official";
}

$<HTMLSelectElement>("viewer-version").onchange = (e) => void show(versions[Number((e.target as HTMLSelectElement).value)]);

$("viewer-official").onclick = async () => {
  const a = paper;
  const file = shown?.file;
  if (!a || !file) return;
  $("viewer-official").hidden = true;
  try {
    await syncing;
    await makeOfficial(a, file);
  } catch (err) {
    alert(`The PDFs were not changed: ${(err as Error).message}`);
    if (paper === a) showVersions();
    return;
  }
  app.refresh();
  if (paper === a) await openPaper(lib().get(a.citekey, a.title)!, { again: true });
};

/** Go to a highlight, in the version of the PDF it is in. */
async function go(h: Shown): Promise<void> {
  const v = h.elsewhere ? versions.find((x) => x.label === h.elsewhere) : versions[0];
  if (!v) return;
  if (v.path !== shown?.path && !(await show(v))) return;
  if (window.innerWidth <= 900) document.body.classList.remove("panel-open");
  viewer.goTo(h.page, h.rects[0]?.y ?? 0);
}

viewer.hooks.closed = reset;

viewer.hooks.pageDrawn = (div, n) => paintPage(div, n);

$("viewer-note").onclick = () => {
  document.body.classList.toggle("panel-open");
  if (window.innerWidth > 900) viewer.refit();
};

// ---------- Reading status, and the next paper ----------

let next: Article | undefined;

/** The next paper to read that has a PDF. From a project's map, the next one of that project. */
function nextPaper(a: Article): Article | undefined {
  const ready = (list: Article[]) => list.filter((x) => x.pdf_path && (x.citekey !== a.citekey || x.title !== a.title));
  const queue = ready(readNext());
  const folder = app.openMapPath ? mapFile(app.openMapPath).folder : "";
  const project = folder && lib().projects().find((p) => sameFolder(folder, p.name))?.name;
  const mine = project ? (queue.find((x) => (x.projects ?? "").split(SEP).includes(project)) ?? ready(lib().search({ project, read: TO_READ }))[0]) : undefined;
  return mine ?? queue[0];
}

function showReading(a: Article): void {
  $("viewer-add").hidden = !isScratchKey(a.citekey);
  // Papers to review have their own status.
  $("viewer-reading").hidden = !!a.note_path;
  if (a.note_path) return;
  const { read } = lib().get(a.citekey, a.title) ?? a;
  $("viewer-status").innerHTML = lib()
    .statuses()
    .map((s) => `<option value="${s.read}" ${s.read === read ? "selected" : ""}>${esc(s.meaning)}</option>`)
    .join("");
  next = nextPaper(a);
  const button = $("viewer-next");
  button.textContent = next ? "Read, open next" : "Mark as read";
  button.title = next ? `Next: ${next.title}` : "";
  button.hidden = !next && read === READ;
}

async function setStatus(a: Article, read: number): Promise<void> {
  await commit({ kind: "status", citekey: a.citekey, title: a.title, read });
  app.refresh();
  app.redrawMap();
}

$<HTMLSelectElement>("viewer-status").onchange = async (e) => {
  const a = paper;
  if (!a) return;
  await setStatus(a, Number((e.target as HTMLSelectElement).value));
  if (paper === a) showReading(a);
};

// A PDF of Scratch.
$("viewer-add").onclick = async () => {
  if (paper) await (await import("./views/inbox")).addShown(paper);
};

$("viewer-next").onclick = async () => {
  const a = paper;
  if (!a) return;
  const then = next;
  await setStatus(a, READ);
  if (paper !== a) return;
  if (then) await openPaper(then, { replace: true });
  else showReading(a);
};

// ---------- The paper on the maps ----------

async function showPlaces(a: Article): Promise<void> {
  if (!online() || a.note_path) return;
  const box = document.createElement("section");
  box.className = "on-maps";
  box.setAttribute("aria-label", "On your maps");
  const maps = allMaps();
  const places = await placesOf(a, maps);
  if (paper !== a) return;
  const names = lib().projects();
  const label = (m: { name: string; folder: string }) => esc([names.find((p) => sameFolder(m.folder, p.name))?.name ?? m.folder, m.name].filter(Boolean).join(" / "));
  const line = (sign: string, says: string, x: { name: string; label?: string }) =>
    `<li><span aria-label="${says}">${sign}</span> ${esc(x.name)}${x.label ? ` <span class="muted">${esc(x.label)}</span>` : ""}</li>`;
  const others = maps.filter((m) => !places.some((p) => p.map.path === m.path));
  box.innerHTML = `
    <div class="on-maps-head"><h3>On your maps</h3>
      ${others.length ? `<select class="small" aria-label="Put on another map"><option value="">+ Put on a map…</option>${others.map((m) => `<option value="${esc(m.path)}">${label(m)}</option>`).join("")}</select>` : ""}</div>
    ${places
      .map(
        (p) => `<div class="place"><button class="link" data-path="${esc(p.map.path)}">${label(p.map)}</button>
          ${p.list ? `<p class="muted small">In the list “${esc(p.list)}”</p>` : ""}
          ${p.from.length + p.to.length ? `<ul>${p.from.map((x) => line("←", "from", x)).join("")}${p.to.map((x) => line("→", "to", x)).join("")}</ul>` : ""}</div>`,
      )
      .join("")}
    ${places.length ? "" : `<p class="muted small">Not on a map yet.</p>`}`;
  const open = async (path: string, how: { at?: Article; add?: Article }) => (await import("./maps")).openMap(path, how);
  box.onclick = (e) => {
    const path = (e.target as HTMLElement).closest<HTMLElement>("[data-path]")?.dataset.path;
    if (path) void open(path, { at: a });
  };
  // On the map, so that it can be put in its place and linked there.
  box.querySelector("select")?.addEventListener("change", (e) => void open((e.target as HTMLSelectElement).value, { add: a }));
  $("reader-panel").appendChild(box);
}

// ---------- Reading the highlights of every version ----------

let syncing: Promise<void> = Promise.resolve();

/** Read the paper's PDFs, copy the highlights of the others to the first one, and list them all. One at a time. */
function sync(): Promise<void> {
  const mine = session;
  syncing = syncing.then(() => (mine === session ? readAll(mine) : undefined)).catch((err) => console.error("Reading the highlights failed", err));
  return syncing;
}

async function readAll(mine: number): Promise<void> {
  const a = paper!;
  const list = [...versions];
  const several = list.length > 1;
  const needText = (fingerprint: string) => several || lib().highlights(a.citekey, a.title).some((h) => h.pdf && h.pdf !== fingerprint);
  const loaded: Loaded[] = [];
  for (const v of list) {
    let r = read.get(v.path) ?? null;
    const doc = v.path === shown?.path ? viewer.currentDoc() : null;
    // The PDF on screen may be closed while it is being read: then it is opened again.
    if (!r && doc) r = await readVersion(doc, a, needText).catch(() => null);
    if (mine !== session) return;
    if (!r && several) r = await viewer.loadBytes(v.path).then(({ bytes }) => withPdf(bytes, (d) => readVersion(d, a, needText))).catch(() => null);
    if (mine !== session) return;
    // Its text is needed once there is another version.
    if (r && (r.text || !several)) read.set(v.path, r);
    loaded.push({ label: v.label, path: v.path, read: r });
  }
  // Without the first one there is nothing to compare with.
  if (!loaded[0]?.read) return;
  panel.saveComments();
  const result = await carryOver(a, loaded);
  if (mine !== session) return;
  place = result.place;
  panel.official = list[0].kind === "official";
  const drawings = loaded.slice(1).flatMap((v) => (v.read?.drawings.count ? [{ ...v.read.drawings, elsewhere: v.label }] : []));
  panel.setHighlights(result.own, result.inFiles, drawings, result.copied > 0);
  repaint();
}

// ---------- Highlights on the pages ----------

/** What is on a page of the PDF on screen: made in the app, or stored in the file. */
function annotationsOn(n: number): Shown[] {
  if (!paper || !shown) return [];
  const fingerprint = viewer.currentDoc()?.fingerprints[0];
  const isHere = (h: Highlight) => (place.has(h.id) ? place.get(h.id) === shown!.path : !h.pdf || h.pdf === fingerprint);
  const own = lib()
    .highlights(paper.citekey, paper.title)
    .filter((h) => h.page === n && isHere(h));
  return [...own, ...untouched(paper, (read.get(shown.path)?.highlights ?? []).filter((h) => h.page === n))];
}

function paintPage(div: HTMLElement, n: number) {
  const marks = div.querySelector<HTMLElement>(".marks");
  if (!marks) return;
  if (!paper || !shown) return;
  // Those stored in the PDF file are already drawn by pdf.js on the canvas.
  marks.innerHTML = annotationsOn(n)
    .filter((h) => isMarkup(h) && !h.fromPdf)
    .flatMap((h) =>
      h.rects.map(
        (r) =>
          `<div class="mark ${h.type ?? ""}" data-id="${esc(h.id)}" style="left:${r.x * 100}%;top:${r.y * 100}%;width:${r.w * 100}%;height:${r.h * 100}%;--c:${esc(COLORS[h.color] ?? h.color)}"></div>`,
      ),
    )
    .join("");
  paintWriting(div);
}

function repaint() {
  // Take off the page what was changed or deleted here, and the comments, which the app draws itself.
  const inFile = (shown && paper && read.get(shown.path)?.highlights) || [];
  const same = new Set(paper ? untouched(paper, inFile) : []);
  if (inFile.length) viewer.hideAnnotations(new Map(inFile.filter((h) => !same.has(h) || (isNote(h) && !h.drawn)).map((h) => [h.annot!, h.page])));
  $("viewer-pages")
    .querySelectorAll<HTMLElement>(".page[data-drawn]")
    .forEach((div) => paintPage(div, Number(div.dataset.page)));
}

// ---------- Creating highlights from a text selection ----------

const toolbar = document.createElement("div");
toolbar.id = "hl-toolbar";
toolbar.hidden = true;
const colourButtons = Object.entries(COLORS)
  .map(([name, c]) => `<button data-color="${name}" title="Highlight ${name}" style="background:${c}"></button>`)
  .join("");
toolbar.innerHTML = colourButtons;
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
  const placeHere = placing && (e.target as HTMLElement).dataset.here !== undefined ? placing : null;
  if (!(color || placeHere) || !range || !paper || !shown) return;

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
  // Lines end with a <br>, which isn't a space for toString().
  const selected = range.cloneContents();
  for (const br of selected.querySelectorAll("br")) br.replaceWith(" ");
  const text = (selected.textContent ?? "").replace(/\s+/g, " ").trim();
  const pdf = viewer.currentDoc()?.fingerprints[0];
  const done = () => {
    window.getSelection()?.removeAllRanges();
    hideToolbar();
  };
  if (placeHere) {
    const parts = [...byPage].map(([page, { rects }]) => ({ page, rects: mergeRects(rects), text: byPage.size === 1 ? text : `${text} (part)` }));
    if (!parts.length || !pdf) return;
    stopPlacing();
    done();
    panel.saveComments();
    // As it is now: its comment may have been edited since.
    const now = lib().highlights(paper.citekey, paper.title).find((h) => h.id === placeHere.id);
    await saveCopies({ ...placeHere, ...now }, parts, pdf);
    return sync();
  }
  const added: Highlight[] = [];
  for (const [page, { rects }] of byPage) {
    const h: Highlight = {
      id: crypto.randomUUID(),
      citekey: paper.citekey,
      title: paper.title,
      page,
      rects: mergeRects(rects),
      text: byPage.size === 1 ? text : `${text} (part)`,
      color: color!,
      comment: "",
      created: new Date().toISOString(),
      pdf,
    };
    place.set(h.id, shown.path);
    await commit({ kind: "highlight", highlight: h });
    added.push(h);
  }
  done();
  panel.add(added);
  repaint();
  // Made on another version: copy it to the first one.
  if (shown && shown.path !== versions[0]?.path) await sync();
});

// ---------- Writing on the page, and exporting it ----------

initWriting({
  paper: () => paper,
  on: annotationsOn,
  changed: (id, h) => {
    if (h && shown) place.set(id, shown.path);
    panel.put(id, h);
    repaint();
  },
  before: () => panel.saveComments(),
});

$("viewer-export").onclick = async () => {
  const [a, v, doc] = [paper, shown, viewer.currentDoc()];
  if (!a || !v || !doc) return;
  const button = $<HTMLButtonElement>("viewer-export");
  saveWriting();
  panel.saveComments();
  button.disabled = true;
  try {
    // What is in the file is known once it was read.
    await syncing;
    const inFile = read.get(v.path)?.highlights ?? [];
    const same = new Set(untouched(a, inFile));
    const own = Array.from({ length: doc.numPages }, (_, i) => annotationsOn(i + 1)).flat().filter((h) => !h.fromPdf);
    const { exportPdf, download } = await import("./exportpdf");
    const { bytes } = await viewer.loadBytes(v.path);
    download(await exportPdf(bytes, doc, own, inFile.filter((h) => !same.has(h))), `${v.path.replace(/^.*\//, "").replace(/\.pdf$/i, "")} (annotated).pdf`);
  } catch (err) {
    alert(`The PDF was not exported: ${(err as Error).message}`);
  } finally {
    button.disabled = false;
  }
};

// ---------- Placing a highlight by hand ----------

/** The highlight whose passage the user is about to select. */
let placing: Shown | null = null;

async function startPlacing(h: Shown): Promise<void> {
  placing = h;
  const bar = $("viewer-placing");
  bar.querySelector("span")!.textContent = `Select the passage in the PDF for “${h.text.length > 90 ? `${h.text.slice(0, 90)}…` : h.text}”`;
  bar.hidden = false;
  toolbar.innerHTML = `<button data-here>Place here</button>`;
  if (window.innerWidth <= 900) document.body.classList.remove("panel-open");
  if (versions[0].path !== shown?.path) await show(versions[0]);
}

function stopPlacing() {
  placing = null;
  $("viewer-placing").hidden = true;
  toolbar.innerHTML = colourButtons;
}

$("viewer-placing").querySelector("button")!.onclick = () => {
  stopPlacing();
  hideToolbar();
};
