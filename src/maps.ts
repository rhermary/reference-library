// Mind maps: JSON Canvas files (the format of Obsidian's Canvas, https://jsoncanvas.org)
// in Maps/<project>/<name>.canvas. Papers are "file" nodes pointing at their note
// (Papers/<citekey>.md), so the same canvas opens in Obsidian.
//
// Interactions (mouse, pen or touch):
//   drag the background to pan, wheel / pinch to zoom
//   click a paper to open its note, drag one from the list on the left to put it on the map
//   double-click (double-tap) a card, group or link to edit it, or press Enter / Edit when it is selected
//   double-click the background to add a text card
//   click a paper in a list card to open its note, scroll over the list to see the rest
//   drag a card to move it, drag its corner to resize
//   drag the dot on a card's edge onto another card to link them
//   select a card or link and press Delete (or the bin button) to remove it

import type { EditorView } from "@codemirror/view";
import { del, get, set } from "./cache";
import { $, app, esc, lib } from "./app";
import { byPlace, colorOf, inside, paperFor, papersOf, type Canvas, type CNode, type Side } from "./canvas";
import type { Article } from "./db";
import { createEditor, textOf } from "./editor";
import { mapFile, mapPath, sameFolder } from "./mapfiles";
import { mapSaved } from "./mapindex";
import { editList, listHtml, listText } from "./maplist";
import { clickedCite, renderMarkdown } from "./markdown";
import { openCited } from "./notepopup";
import { notePath } from "./notes";
import { repoint } from "./papernotes";
import * as drive from "./drive";
import * as tabs from "./tabs";
import { shortVenue } from "./venues";
import { drawAround, initWorkspace, notePaper, openNote, resetWorkspace, setMode } from "./workspace";
import { bindZoom } from "./zoom";

/** An open map. Saves keep a reference to it, so they finish correctly after another map is opened. */
interface OpenMap {
  path: string;
  canvas: Canvas;
  /** "" until the file exists on OneDrive. */
  eTag: string;
  dirty: boolean;
  saving: Promise<void>;
}

let map: OpenMap | null = null;
let canvas: Canvas = { nodes: [], edges: [] };
let view = { x: 0, y: 0, k: 1 };
let selected: { kind: "node" | "edge"; id: string } | null = null;
let editing: { node: CNode; editor: EditorView; finish: () => void } | null = null;
let saveTimer: number | undefined;

const uid = () => crypto.randomUUID().replace(/-/g, "").slice(0, 16);

// ---------- Files ----------

interface CachedMap {
  canvas: Canvas;
  eTag: string;
  /** Has changes that never reached OneDrive. */
  dirty?: boolean;
}

const cacheKey = (path: string) => `map:${path}`;

async function loadMap(path: string): Promise<OpenMap> {
  const cached = await get<CachedMap>(cacheKey(path));
  const opened = (c: Partial<Canvas> | undefined, eTag: string, dirty = false): OpenMap => ({
    path,
    canvas: { nodes: c?.nodes ?? [], edges: c?.edges ?? [] },
    eTag,
    dirty,
    saving: Promise.resolve(),
  });
  try {
    const item = await drive.getItemOrNull(path);
    // Changes kept on this device: carry on with them. Saving finds out if the file changed since.
    if (cached?.dirty) return opened(cached.canvas, cached.eTag, true);
    if (!item) return opened(undefined, "");
    const text = new TextDecoder().decode(await drive.downloadById(item.id));
    const m = opened(JSON.parse(text || "{}"), item.eTag);
    await set(cacheKey(path), { canvas: m.canvas, eTag: m.eTag } satisfies CachedMap);
    return m;
  } catch (err) {
    if (!cached) throw err;
    return opened(cached.canvas, cached.eTag, cached.dirty);
  }
}

function scheduleSave() {
  if (!map) return;
  map.dirty = true;
  drawAround();
  setState("Unsaved");
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => void saveMap(), 1500);
}

function saveMap(force = false): Promise<void> {
  window.clearTimeout(saveTimer);
  const m = map;
  if (!m || (!m.dirty && !force)) return m?.saving ?? Promise.resolve();
  for (const n of m.canvas.nodes) if (n.papers) n.text = listText(n);
  repoint(m.canvas);
  const text = JSON.stringify(m.canvas, null, "\t");
  const copy: Canvas = JSON.parse(text);
  m.dirty = false;
  setState("Saving…");
  mapSaved(m.path, copy);
  m.saving = m.saving.then(async () => {
    await set(cacheKey(m.path), { canvas: copy, eTag: m.eTag, dirty: true } satisfies CachedMap);
    try {
      const item = await drive.upload(m.path, new TextEncoder().encode(text), force ? undefined : m.eTag || "new");
      m.eTag = item.eTag;
      await set(cacheKey(m.path), { canvas: copy, eTag: m.eTag } satisfies CachedMap);
      if (map === m && !m.dirty) setState("Saved");
    } catch (err) {
      m.dirty = true;
      if (map !== m) return; // kept on this device, saved the next time it is opened
      if (err instanceof drive.ConflictError) showConflict(m);
      else setState("Saved on this device only");
    }
  });
  return m.saving;
}

function showConflict(m: OpenMap) {
  setState("Changed elsewhere");
  const box = $("map-conflict");
  box.hidden = false;
  box.innerHTML = `This map was changed somewhere else (Obsidian or another device).
    <button class="small" id="mc-mine">Keep mine</button> <button class="small ghost" id="mc-theirs">Load theirs</button>`;
  $("mc-mine").onclick = () => {
    box.hidden = true;
    void saveMap(true);
  };
  $("mc-theirs").onclick = async () => {
    box.hidden = true;
    editing?.finish();
    window.clearTimeout(saveTimer);
    m.dirty = false;
    await set(cacheKey(m.path), { canvas: m.canvas, eTag: "" } satisfies CachedMap);
    await showMap(m.path, false, true);
  };
}

function setState(t: string) {
  $("map-state").textContent = t;
}

// ---------- Opening ----------

/** The project of the open map. */
function project(): string | null {
  const folder = map ? mapFile(map.path).folder : "";
  return lib().projects().find((p) => folder && sameFolder(folder, p.name))?.name ?? null;
}

initWorkspace({
  canvas: () => canvas,
  project,
  add: addPaper,
  show: (a) => {
    // Its own card rather than a list it is in.
    const n = canvas.nodes.filter((x) => papersOf(x).some((p) => p.citekey === a.citekey)).sort((x, y) => Number(x.type !== "file") - Number(y.type !== "file"))[0];
    if (!n) return;
    select({ kind: "node", id: n.id });
    reveal(n);
  },
});

/** Open a map in its tab, optionally at a paper. With `create`, a map that doesn't exist yet is saved right away. `replace` uses the present tab. */
export async function openMap(path: string, { create = false, at, add, replace }: { create?: boolean; at?: Article; add?: Article; replace?: boolean } = {}): Promise<void> {
  tabs.opened(tabs.fileTab("map", path), replace);
  if (!map || app.openMapPath !== path) await showMap(path, create);
  if (app.openMapPath !== path || !map) return;
  const n = at && canvas.nodes.find((x) => x.type === "file" && paperFor(x.file)?.citekey === at.citekey);
  if (n) {
    select({ kind: "node", id: n.id });
    reveal(n, true);
  }
  if (add) addPaper(add);
}

/** The maps shown before, as they were left: going back to one takes no time. */
interface Kept {
  map: OpenMap;
  view: typeof view;
  mode: string;
  note: Article | null;
}
const MAX_KEPT = 10;
const kept = new Map<string, Kept>();

/** `again` reads the file again, and only keeps the place. */
async function showMap(path: string, create = false, again = false): Promise<void> {
  void leaveMap();
  const before = kept.get(path);
  $("maps").hidden = false;
  app.openMapPath = path;
  app.navChanged();
  const file = mapFile(path);
  $("maps-title").textContent = lib().projects().find((p) => sameFolder(file.folder, p.name))?.name ?? (file.folder || file.name);
  resetWorkspace();
  for (const id of ["maps-tools", "maps-modes", "map-papers"]) $(id).hidden = true;
  $("map-outline").innerHTML = "";
  $("maps-body").innerHTML = `<p class="muted center">Opening…</p>`;
  let loaded: OpenMap;
  try {
    loaded = before && !again ? before.map : await loadMap(path);
  } catch (err) {
    if (app.openMapPath === path) $("maps-body").innerHTML = `<p class="muted center">Could not open this map: ${esc((err as Error).message)}</p>`;
    return;
  }
  if (app.openMapPath !== path) return;
  map = loaded;
  canvas = loaded.canvas;
  for (const id of ["maps-tools", "maps-modes", "map-papers"]) $(id).hidden = false;
  setMode(before?.mode ?? (canvas.nodes.length ? "outline" : "papers"));
  $("maps-body").innerHTML = `
    <div id="map-conflict" class="warn floating" hidden></div>
    <div id="map-stage" tabindex="0">
      <svg id="map-edges"><defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
        <path d="M0,0 L10,5 L0,10 z" class="arrow"/></marker></defs><g id="map-edge-g"></g></svg>
      <div id="map-world"></div>
    </div>
    <div id="map-search" class="card floating" hidden>
      <input id="map-search-q" placeholder="Find a paper to add…" />
      <ul class="hits" id="map-search-hits"></ul>
    </div>`;
  fillProjects(file.folder);
  select(null);
  fitView();
  if (before && fitted) view = before.view;
  render();
  drawAround();
  bindStage();
  setState(map.eTag ? "Saved" : "New map");
  if (before?.note && fitted) void openNote(before.note, false);
  if (before && !again) void readNewer(loaded);
  if (create && !map.eTag) map.dirty = true;
  if (map.dirty) {
    await saveMap();
    await app.mapsChanged();
  }
}

/** A map shown as it was left may have been changed elsewhere since. */
async function readNewer(m: OpenMap): Promise<void> {
  await m.saving;
  const item = await drive.getItemOrNull(m.path).catch(() => null);
  if (map === m && item && item.eTag !== m.eTag && !m.dirty && !editing) await showMap(m.path, false, true);
}

/** Save the open map and let go of it. */
function leaveMap(): Promise<void> {
  editing?.finish();
  if (map) {
    kept.delete(map.path);
    kept.set(map.path, { map, view: { ...view }, mode: $("maps").dataset.mode ?? "outline", note: notePaper() });
    for (const old of [...kept.keys()].slice(0, -MAX_KEPT)) kept.delete(old);
  }
  const saved = saveMap();
  map = null;
  canvas = { nodes: [], edges: [] };
  selected = null;
  return saved;
}

function closeMap(): Promise<void> {
  const saved = leaveMap();
  resetWorkspace();
  $("maps").hidden = true;
  app.openMapPath = null;
  app.navChanged();
  return saved;
}
app.closeMap = closeMap;
app.redrawMap = () => {
  if (!map) return;
  render();
  drawAround();
};
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") void saveMap();
});

$("map-remove").onclick = () => void deleteMap();

/** Delete the open map. The papers on it and their notes stay. */
async function deleteMap(): Promise<void> {
  const path = app.openMapPath;
  if (!path) return;
  const { name } = mapFile(path);
  const where = drive.hasRecycleBin() ? "You can get it back from the OneDrive recycle bin." : "This can't be undone.";
  if (!confirm(`Delete the map “${name}”? Its papers and their notes stay in your library. ${where}`)) return;
  // Saved first: nothing is lost if it can't be deleted, and nothing writes it again after.
  await closeMap();
  kept.delete(path);
  await tabs.close(tabs.fileTab("map", path).id);
  try {
    const item = await drive.getItemOrNull(path);
    if (item) await drive.removeItem(item.id);
    await del(cacheKey(path));
  } catch (err) {
    alert(`The map wasn't deleted: ${(err as Error).message}`);
  }
  await app.mapsChanged();
}

function fillProjects(folder: string) {
  const el = $("map-project") as HTMLSelectElement;
  const projects = lib().projects().map((p) => p.name);
  const current = projects.find((p) => sameFolder(folder, p));
  el.innerHTML =
    `<option value="">No project</option>` +
    projects.map((p) => `<option ${p === current ? "selected" : ""}>${esc(p)}</option>`).join("") +
    (folder && !current ? `<option value="${esc(folder)}" selected>${esc(folder)}</option>` : "");
}

/** Move the map to another project's folder. */
$("map-project").onchange = async () => {
  const m = map;
  if (!m) return;
  const from = mapFile(m.path);
  const to = mapPath(($("map-project") as HTMLSelectElement).value || null, from.name);
  try {
    editing?.finish();
    await saveMap();
    const item = await drive.getItem(m.path);
    await drive.moveItem(item.id, to.replace(/\/[^/]*$/, ""), `${from.name}.canvas`);
    if (map === m) {
      app.openMapPath = to;
      $("maps-title").textContent = ($("map-project") as HTMLSelectElement).value || from.name;
    }
    const moved = await drive.getItem(to);
    tabs.moved(tabs.fileTab("map", from.path).id, tabs.fileTab("map", to));
    kept.delete(from.path);
    m.path = to;
    m.eTag = moved.eTag;
    setState("Saved");
    if (map === m) drawAround();
    await app.mapsChanged();
  } catch (err) {
    fillProjects(from.folder);
    if (map === m) app.openMapPath = m.path;
    setState(`Not moved: ${(err as Error).message.includes("(409)") ? "that project already has a map with this name" : (err as Error).message}`);
  }
};

// ---------- Rendering ----------

/** False until the map was fitted to a visible stage: on a phone it starts behind the outline. */
let fitted = false;

function fitView() {
  const stage = $("map-stage");
  fitted = stage.clientWidth > 0;
  const w = stage.clientWidth || window.innerWidth;
  const h = stage.clientHeight || window.innerHeight;
  if (!canvas.nodes.length) {
    view = { x: w / 2, y: h / 2, k: 1 };
    return;
  }
  const xs = canvas.nodes.flatMap((n) => [n.x, n.x + n.width]);
  const ys = canvas.nodes.flatMap((n) => [n.y, n.y + n.height]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const k = Math.min(1.2, Math.max(0.2, Math.min((w - 80) / (x1 - x0 || 1), (h - 80) / (y1 - y0 || 1))));
  view = { k, x: w / 2 - ((x0 + x1) / 2) * k, y: h / 2 - ((y0 + y1) / 2) * k };
}

/** Move the map so that a card is in view, or in the middle. */
function reveal(n: CNode, centred = false) {
  const { clientWidth: w, clientHeight: h } = $("map-stage");
  if (!w) return;
  const x = view.x + n.x * view.k;
  const y = view.y + n.y * view.k;
  if (centred || x < 10 || y < 10 || x + n.width * view.k > w - 10 || y + n.height * view.k > h - 10) {
    view.x = w / 2 - (n.x + n.width / 2) * view.k;
    view.y = h / 2 - (n.y + n.height / 2) * view.k;
    applyView();
  }
}

/** Rendered Markdown by source text, because cards are drawn again on every move. */
const rendered = new Map<string, string>();
function markdown(text: string): string {
  let html = rendered.get(text);
  if (html === undefined) {
    if (rendered.size > 500) rendered.clear();
    rendered.set(text, (html = renderMarkdown(text)));
  }
  return html;
}

function nodeHtml(n: CNode): string {
  const sel = selected?.kind === "node" && selected.id === n.id ? " selected" : "";
  const color = colorOf(n.color);
  const style = `left:${n.x}px;top:${n.y}px;width:${n.width}px;height:${n.height}px;${color ? `--node:${color};` : ""}`;
  let inner = "";
  if (n.type === "group") {
    inner = `<div class="group-label">${esc(n.label || "Group")}</div>`;
  } else if (n.papers) {
    inner = listHtml(n);
  } else if (n.type === "text") {
    inner = `<div class="text markdown">${markdown(n.text ?? "")}</div>`;
  } else if (n.type === "file") {
    const a = paperFor(n.file);
    inner = a
      ? `<div class="paper status-card" data-status="${a.read}"><div class="title">${esc(a.title)}</div>
           <div class="meta">${esc(shortVenue(a.venue))} ${a.year ?? ""} · ${esc(a.citekey)}</div></div>`
      : `<div class="text muted">${esc(n.file ?? "")}</div>`;
  } else if (n.type === "link") {
    inner = `<div class="text"><a href="${esc(n.url)}" target="_blank" rel="noopener">${esc(n.url)}</a></div>`;
  }
  const handles = n.type === "group" ? "" : (["top", "right", "bottom", "left"] as Side[]).map((s) => `<span class="handle ${s}" data-side="${s}"></span>`).join("");
  return `<div class="node ${n.type}${color ? " coloured" : ""}${n.papers ? " list" : ""}${sel}" data-id="${esc(n.id)}" style="${style}">${inner}${handles}<span class="resize"></span></div>`;
}

function anchor(n: CNode, side: Side): [number, number] {
  switch (side) {
    case "top":
      return [n.x + n.width / 2, n.y];
    case "bottom":
      return [n.x + n.width / 2, n.y + n.height];
    case "left":
      return [n.x, n.y + n.height / 2];
    case "right":
      return [n.x + n.width, n.y + n.height / 2];
  }
}

/** The sides facing each other, when the canvas file doesn't say. */
function bestSides(a: CNode, b: CNode): [Side, Side] {
  const dx = b.x + b.width / 2 - (a.x + a.width / 2);
  const dy = b.y + b.height / 2 - (a.y + a.height / 2);
  if (Math.abs(dx) > Math.abs(dy)) return dx > 0 ? ["right", "left"] : ["left", "right"];
  return dy > 0 ? ["bottom", "top"] : ["top", "bottom"];
}

function curve([x1, y1]: [number, number], s1: Side, [x2, y2]: [number, number], s2: Side): string {
  const d = Math.max(40, Math.hypot(x2 - x1, y2 - y1) / 3);
  const off = (s: Side): [number, number] => (s === "top" ? [0, -d] : s === "bottom" ? [0, d] : s === "left" ? [-d, 0] : [d, 0]);
  const [a, b] = off(s1);
  const [c, e] = off(s2);
  return `M${x1},${y1} C${x1 + a},${y1 + b} ${x2 + c},${y2 + e} ${x2},${y2}`;
}

/** Apply panning and zooming, without drawing the cards again. */
function applyView() {
  $("map-world").style.transform = `translate(${view.x}px,${view.y}px) scale(${view.k})`;
  $("map-edge-g").setAttribute("transform", `translate(${view.x},${view.y}) scale(${view.k})`);
}

const listId = (rows: HTMLElement) => rows.closest<HTMLElement>(".node")!.dataset.id;

function render() {
  const world = document.getElementById("map-world");
  // Drawing again would remove the editor; finishing the edit draws.
  if (!world || editing) return;
  applyView();
  const scrolled = new Map([...world.querySelectorAll<HTMLElement>(".list-rows")].map((el) => [listId(el), el.scrollTop]));
  // Groups first so they sit behind the cards.
  world.innerHTML = [...canvas.nodes].sort((a, b) => Number(b.type === "group") - Number(a.type === "group")).map(nodeHtml).join("");
  for (const el of world.querySelectorAll<HTMLElement>(".list-rows")) el.scrollTop = scrolled.get(listId(el)) ?? 0;
  const byId = new Map(canvas.nodes.map((n) => [n.id, n]));
  $("map-edge-g").innerHTML = canvas.edges
    .map((e) => {
      const a = byId.get(e.fromNode);
      const b = byId.get(e.toNode);
      if (!a || !b) return "";
      const [s1, s2] = bestSides(a, b);
      const from = e.fromSide ?? s1;
      const to = e.toSide ?? s2;
      const d = curve(anchor(a, from), from, anchor(b, to), to);
      const sel = selected?.kind === "edge" && selected.id === e.id ? " selected" : "";
      const color = colorOf(e.color) || "var(--muted)";
      const [lx, ly] = midpoint(anchor(a, from), anchor(b, to));
      return `<g class="edge${sel}" data-edge="${esc(e.id)}">
        <path d="${d}" class="hit"/>
        <path d="${d}" stroke="${color}" ${e.toEnd === "none" ? "" : `marker-end="url(#arrow)"`}/>
        ${e.label ? `<text x="${lx}" y="${ly}">${esc(e.label)}</text>` : ""}</g>`;
    })
    .join("");
}

const midpoint = (a: [number, number], b: [number, number]) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

// ---------- Interaction ----------

function toWorld(clientX: number, clientY: number): [number, number] {
  const r = $("map-stage").getBoundingClientRect();
  return [(clientX - r.left - view.x) / view.k, (clientY - r.top - view.y) / view.k];
}

function nodeAt(x: number, y: number, skip?: string): CNode | undefined {
  // Cards before groups, topmost first.
  return [...canvas.nodes]
    .reverse()
    .sort((a, b) => Number(a.type === "group") - Number(b.type === "group"))
    .find((n) => n.id !== skip && x >= n.x && x <= n.x + n.width && y >= n.y && y <= n.y + n.height);
}

let sizes: ResizeObserver | null = null;

function bindStage() {
  const stage = $("map-stage");
  sizes?.disconnect();
  sizes = new ResizeObserver(() => {
    if (fitted || !stage.clientWidth) return;
    fitView();
    applyView();
  });
  sizes.observe(stage);
  const pointers = new Map<number, { x: number; y: number }>();
  let action:
    | { kind: "pan"; sx: number; sy: number; vx: number; vy: number }
    | { kind: "move"; ids: string[]; sx: number; sy: number; start: Map<string, [number, number]> }
    | { kind: "scroll"; id: string; sy: number; top: number }
    | { kind: "resize"; id: string; sx: number; sy: number; w: number; h: number }
    | { kind: "link"; from: string; side: Side; line: SVGPathElement }
    | { kind: "pinch"; d: number; k: number; cx: number; cy: number; vx: number; vy: number }
    | null = null;
  let moved = false;
  /** What was pressed: the elements themselves are replaced when the map is drawn again. */
  let pressed: { node?: string; paper?: string; cite?: string; href?: string } = {};
  let lastTap = { t: 0, x: 0, y: 0 };

  stage.onpointerdown = (e) => {
    if (e.button > 0) return;
    if ((e.target as Element).closest(".node-edit")) return;
    editing?.finish();
    stage.focus({ preventScroll: true });
    stage.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    moved = false;
    if (pointers.size === 2) {
      const [p1, p2] = [...pointers.values()];
      action = { kind: "pinch", d: Math.hypot(p1.x - p2.x, p1.y - p2.y), k: view.k, cx: (p1.x + p2.x) / 2, cy: (p1.y + p2.y) / 2, vx: view.x, vy: view.y };
      return;
    }
    const t = e.target as HTMLElement;
    const nodeEl = t.closest<HTMLElement>(".node");
    const edgeEl = (t as Element).closest?.("[data-edge]") as SVGGElement | null;
    const rows = t.closest<HTMLElement>(".list-rows");
    // By touch, a list that is selected scrolls; its top still drags the card.
    const scrolls = e.pointerType === "touch" && rows && selected?.id === nodeEl?.dataset.id && rows.scrollHeight > rows.clientHeight;
    pressed = { node: nodeEl?.dataset.id, paper: t.closest<HTMLElement>("[data-paper]")?.dataset.paper, cite: clickedCite(t), href: t.closest<HTMLAnchorElement>("a[target=_blank]")?.href };
    if (t.classList.contains("handle") && nodeEl) {
      const line = document.createElementNS("http://www.w3.org/2000/svg", "path");
      line.setAttribute("class", "drawing");
      $("map-edge-g").appendChild(line);
      action = { kind: "link", from: nodeEl.dataset.id!, side: t.dataset.side as Side, line };
    } else if (t.classList.contains("resize") && nodeEl) {
      const n = canvas.nodes.find((x) => x.id === nodeEl.dataset.id)!;
      action = { kind: "resize", id: n.id, sx: e.clientX, sy: e.clientY, w: n.width, h: n.height };
    } else if (nodeEl && scrolls) {
      action = { kind: "scroll", id: nodeEl.dataset.id!, sy: e.clientY, top: rows.scrollTop };
    } else if (nodeEl) {
      const n = canvas.nodes.find((x) => x.id === nodeEl.dataset.id)!;
      select({ kind: "node", id: n.id });
      // Moving a group moves what is inside it.
      const ids = [n.id, ...(n.type === "group" ? inside(n, canvas.nodes).map((c) => c.id) : [])];
      action = { kind: "move", ids, sx: e.clientX, sy: e.clientY, start: new Map(ids.map((id) => {
        const m = canvas.nodes.find((x) => x.id === id)!;
        return [id, [m.x, m.y]];
      })) };
    } else if (edgeEl) {
      select({ kind: "edge", id: edgeEl.dataset.edge! });
      action = null;
    } else {
      select(null);
      action = { kind: "pan", sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y };
    }
  };

  stage.onpointermove = (e) => {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (!action) return;
    const dx = e.clientX - ("sx" in action ? action.sx : 0);
    const dy = e.clientY - ("sy" in action ? action.sy : 0);
    if (Math.abs(dx) + Math.abs(dy) > (e.pointerType === "mouse" ? 3 : 8)) moved = true;
    if (!moved && action.kind === "move") return;
    if (action.kind === "pan") {
      view.x = action.vx + dx;
      view.y = action.vy + dy;
      applyView();
    } else if (action.kind === "pinch" && pointers.size === 2) {
      const [p1, p2] = [...pointers.values()];
      const k = Math.min(3, Math.max(0.15, action.k * (Math.hypot(p1.x - p2.x, p1.y - p2.y) / action.d)));
      const r = stage.getBoundingClientRect();
      const cx = action.cx - r.left;
      const cy = action.cy - r.top;
      view = { k, x: cx - ((cx - action.vx) * k) / action.k, y: cy - ((cy - action.vy) * k) / action.k };
      moved = true;
      applyView();
    } else if (action.kind === "move") {
      for (const id of action.ids) {
        const n = canvas.nodes.find((x) => x.id === id)!;
        const [x0, y0] = action.start.get(id)!;
        n.x = Math.round(x0 + dx / view.k);
        n.y = Math.round(y0 + dy / view.k);
      }
      render();
    } else if (action.kind === "scroll") {
      const rows = stage.querySelector<HTMLElement>(`[data-id="${CSS.escape(action.id)}"] .list-rows`);
      if (rows && moved) rows.scrollTop = action.top - dy / view.k;
    } else if (action.kind === "resize") {
      const id = action.id;
      const n = canvas.nodes.find((x) => x.id === id)!;
      n.width = Math.max(80, Math.round(action.w + dx / view.k));
      n.height = Math.max(40, Math.round(action.h + dy / view.k));
      render();
    } else if (action.kind === "link") {
      const from = canvas.nodes.find((x) => x.id === (action as { from: string }).from)!;
      const [x, y] = toWorld(e.clientX, e.clientY);
      action.line.setAttribute("d", `M${anchor(from, action.side).join(",")} L${x},${y}`);
      $("map-edge-g").appendChild(action.line);
    }
  };

  stage.onpointerup = (e) => {
    pointers.delete(e.pointerId);
    const a = action;
    action = pointers.size ? action : null;
    if (a?.kind === "link") {
      a.line.remove();
      const [x, y] = toWorld(e.clientX, e.clientY);
      const target = nodeAt(x, y, a.from);
      if (target && target.type !== "group") {
        const [, toSide] = bestSides(canvas.nodes.find((n) => n.id === a.from)!, target);
        canvas.edges.push({ id: uid(), fromNode: a.from, fromSide: a.side, toNode: target.id, toSide, toEnd: "arrow" });
        scheduleSave();
      }
      render();
      return;
    }
    if ((a?.kind === "move" || a?.kind === "resize") && moved) scheduleSave();
    if (moved || pointers.size || e.type === "pointercancel") return;
    const now = Date.now();
    const twice = now - lastTap.t < 400 && Math.abs(e.clientX - lastTap.x) < 20 && Math.abs(e.clientY - lastTap.y) < 20;
    lastTap = twice ? { t: 0, x: 0, y: 0 } : { t: now, x: e.clientX, y: e.clientY };
    if (twice) return onDouble(e.clientX, e.clientY);
    if (pressed.cite) return void openCited(pressed.cite);
    if (pressed.href) return void window.open(pressed.href, "_blank", "noopener");
    const n = canvas.nodes.find((x) => x.id === pressed.node);
    const paper = pressed.paper ? lib().byCitekey(pressed.paper) : n?.type === "file" && a?.kind === "move" ? paperFor(n.file) : undefined;
    if (paper) void openNote(paper);
  };
  stage.onpointercancel = stage.onpointerup;
  // Links are followed above, so that dragging a card by its link doesn't open it.
  stage.onclick = (e) => {
    if ((e.target as Element).closest("a")) e.preventDefault();
  };

  const zoomAt = (factor: number, x: number, y: number) => {
    const r = stage.getBoundingClientRect();
    const [cx, cy] = [x - r.left, y - r.top];
    const k = Math.min(3, Math.max(0.15, view.k * factor));
    view = { k, x: cx - ((cx - view.x) * k) / view.k, y: cy - ((cy - view.y) * k) / view.k };
    applyView();
  };
  // Touch pinches are handled with the pointer events above.
  bindZoom(stage, zoomAt, { touch: false });
  // A wheel gesture that starts over a long list scrolls it, any other one moves the map,
  // even when a list passes under the pointer.
  let lastWheel = 0;
  let wheelList: string | undefined;
  stage.onwheel = (e) => {
    if (e.ctrlKey || e.metaKey) return;
    if (e.timeStamp - lastWheel > 250) {
      const rows = (e.target as Element).closest<HTMLElement>(".list-rows");
      wheelList = rows && rows.scrollHeight > rows.clientHeight ? listId(rows) : undefined;
    }
    lastWheel = e.timeStamp;
    if (wheelList) {
      e.preventDefault();
      const rows = stage.querySelector<HTMLElement>(`[data-id="${CSS.escape(wheelList)}"] .list-rows`);
      if (rows) rows.scrollTop += e.deltaY;
      return;
    }
    e.preventDefault();
    view.x -= e.deltaX;
    view.y -= e.deltaY;
    applyView();
  };

  stage.onkeydown = (e) => {
    if (!selected || (e.target as HTMLElement).closest(".node-edit")) return;
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      removeSelected();
    } else if (e.key === "Enter") {
      e.preventDefault();
      editSelected();
    }
  };
}

function select(s: typeof selected) {
  selected = s;
  render();
  const n = s?.kind === "node" ? canvas.nodes.find((x) => x.id === s.id) : undefined;
  $("map-edit").hidden = !s || n?.type === "link" || (n?.type === "file" && !paperFor(n.file));
  $("map-edit").textContent = n?.type === "file" ? "Open note" : "Edit";
  $("map-selection").hidden = !s;
}

function removeSelected() {
  if (editing) editing.finish();
  if (!selected) return;
  if (selected.kind === "node") {
    const id = selected.id;
    canvas.nodes = canvas.nodes.filter((n) => n.id !== id);
    canvas.edges = canvas.edges.filter((e) => e.fromNode !== id && e.toNode !== id);
  } else {
    const id = selected.id;
    canvas.edges = canvas.edges.filter((e) => e.id !== id);
  }
  select(null);
  scheduleSave();
}

/** Edit the selected card, group or link; for a paper, open its note. */
function editSelected() {
  if (selected?.kind === "edge") return editEdge(selected.id);
  const n = canvas.nodes.find((x) => x.id === selected?.id);
  const paper = n?.type === "file" ? paperFor(n.file) : undefined;
  if (paper) void openNote(paper);
  else if (n?.papers) editListCard(n);
  else if (n?.type === "text" || n?.type === "group") editNode(n);
}

/** Double click: edit what is there, or add a text card on the background. */
function onDouble(clientX: number, clientY: number) {
  // The first click already selected the card, group or link.
  if (selected) return editSelected();
  addText(...toWorld(clientX, clientY));
}

function addText(x: number, y: number) {
  const node: CNode = { id: uid(), type: "text", x: Math.round(x - 130), y: Math.round(y - 40), width: 260, height: 80, text: "" };
  canvas.nodes.push(node);
  select({ kind: "node", id: node.id });
  editNode(node);
}

function editListCard(n: CNode) {
  editList(n, undefined, (content) => {
    Object.assign(n, content);
    scheduleSave();
    render();
  });
}

const nodeEl = (n: CNode) => $("map-world").querySelector<HTMLElement>(`[data-id="${CSS.escape(n.id)}"]`);

function editNode(n: CNode) {
  editing?.finish();
  const el = nodeEl(n);
  if (!el) return;
  const field = n.type === "group" ? "label" : "text";
  const box = document.createElement("div");
  box.className = `node-edit edit-${field}`;
  el.appendChild(box);
  const editor = createEditor(box, {
    text: n[field] ?? "",
    placeholder: n.type === "group" ? "Group name" : "Markdown. Type @ to cite a paper.",
    onCite: (key) => void openCited(key),
    onDone: () => {
      editing?.finish();
      $("map-stage").focus({ preventScroll: true });
    },
    popupParent: $("maps"),
  });
  const finish = () => {
    if (editing?.editor !== editor) return;
    editing = null;
    const text = textOf(editor);
    editor.destroy();
    if (n.type === "text" && !text.trim()) {
      canvas.nodes = canvas.nodes.filter((x) => x !== n);
      canvas.edges = canvas.edges.filter((x) => x.fromNode !== n.id && x.toNode !== n.id);
      select(null);
      scheduleSave();
      return;
    }
    if (text !== (n[field] ?? "")) {
      n[field] = text;
      scheduleSave();
    }
    render();
    // Make room for the whole text.
    const body = nodeEl(n)?.querySelector<HTMLElement>(".text");
    if (body && body.scrollHeight > body.clientHeight) {
      n.height += body.scrollHeight - body.clientHeight;
      render();
    }
  };
  editing = { node: n, editor, finish };
  editor.contentDOM.addEventListener("blur", () => {
    // Not when only the browser window lost focus, or the suggestion list was tapped.
    window.setTimeout(() => {
      if (editing?.editor === editor && document.hasFocus() && !editor.hasFocus) finish();
    }, 150);
  });
  editor.dispatch({ selection: { anchor: editor.state.doc.length } });
  editor.focus();
}

function editEdge(id: string) {
  const e = canvas.edges.find((x) => x.id === id);
  if (!e) return;
  const label = window.prompt("Label for this link", e.label ?? "");
  if (label === null) return;
  e.label = label || undefined;
  scheduleSave();
  render();
}

// ---------- Toolbar ----------

function centre(): [number, number] {
  const stage = $("map-stage");
  return [(stage.clientWidth / 2 - view.x) / view.k, (stage.clientHeight / 2 - view.y) / view.k];
}

/** Move a new card to the right until it covers no other. */
function stepAside(node: CNode) {
  const covers = (n: CNode) => n.type !== "group" && n.x < node.x + node.width && node.x < n.x + n.width && n.y < node.y + node.height && node.y < n.y + n.height;
  for (let n = canvas.nodes.find(covers); n; n = canvas.nodes.find(covers)) node.x = n.x + n.width + 30;
}

function addPaper(a: Article, at?: { x: number; y: number }) {
  const node: CNode = { id: uid(), type: "file", file: notePath(a.citekey), x: 0, y: 0, width: 300, height: 100 };
  const last = [...canvas.nodes].sort(byPlace).pop();
  if (at || $("map-stage").clientWidth || !last) {
    const [x, y] = at ? toWorld(at.x, at.y) : centre();
    Object.assign(node, { x: Math.round(x - 150), y: Math.round(y - 50) });
  } else Object.assign(node, { x: last.x, y: last.y + last.height + 40 }); // the map isn't on screen
  if (!at) stepAside(node);
  canvas.nodes.push(node);
  scheduleSave();
  select({ kind: "node", id: node.id });
  reveal(node);
}

$("map-add-paper").onclick = () => {
  const box = $("map-search");
  box.hidden = !box.hidden;
  if (box.hidden) return;
  const q = $("map-search-q") as HTMLInputElement;
  q.focus();
  q.oninput = () => {
    const hits = q.value.trim().length < 2 ? [] : lib().search({ text: q.value, limit: 8 });
    $("map-search-hits").innerHTML = hits
      .map((a, i) => `<li><button class="hit" data-i="${i}"><span class="title">${esc(a.title)}</span>
        <span class="meta">${esc(shortVenue(a.venue))} ${a.year ?? ""} · ${esc(a.citekey)}</span></button></li>`)
      .join("");
    $("map-search-hits").querySelectorAll<HTMLButtonElement>("[data-i]").forEach((b) => {
      b.onclick = () => {
        addPaper(hits[Number(b.dataset.i)]);
        box.hidden = true;
        q.value = "";
        $("map-search-hits").innerHTML = "";
      };
    });
  };
};

$("map-add-text").onclick = () => addText(...centre());

$("map-add-list").onclick = () => {
  editing?.finish();
  const [x, y] = centre();
  editList(null, project() ?? undefined, (content) => {
    const node: CNode = { id: uid(), type: "text", x: Math.round(x - 170), y: Math.round(y - 190), width: 340, height: 380, ...content };
    stepAside(node);
    canvas.nodes.push(node);
    scheduleSave();
    select({ kind: "node", id: node.id });
  });
};

$("map-add-group").onclick = () => {
  const [x, y] = centre();
  const node: CNode = { id: uid(), type: "group", label: "", x: Math.round(x - 300), y: Math.round(y - 200), width: 600, height: 400 };
  canvas.nodes.push(node);
  scheduleSave();
  select({ kind: "node", id: node.id });
  editNode(node);
};

$("map-edit").onclick = editSelected;
$("map-delete").onclick = removeSelected;
$("map-fit").onclick = () => {
  fitView();
  applyView();
};

$("map-color").onchange = () => {
  const value = ($("map-color") as HTMLSelectElement).value;
  if (!selected) return;
  const target = selected.kind === "node" ? canvas.nodes.find((n) => n.id === selected!.id) : canvas.edges.find((e) => e.id === selected!.id);
  if (target) target.color = value || undefined;
  ($("map-color") as HTMLSelectElement).value = "";
  scheduleSave();
  render();
};
