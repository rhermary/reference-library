// Mind maps: JSON Canvas files (the format of Obsidian's Canvas, https://jsoncanvas.org)
// in Maps/<name>.canvas. Papers are "file" nodes pointing at their note
// (Notes/<citekey>.md), so the same canvas opens in Obsidian.
//
// Interactions (mouse, pen or touch):
//   drag the background to pan, wheel / pinch to zoom
//   drag a card to move it, drag its corner to resize
//   drag the dot on a card's edge onto another card to link them
//   double-click (double-tap) the background to add a text card, a card to edit or open it
//   select a card or link and press Delete (or the bin button) to remove it

import { get, set } from "idb-keyval";
import { $, esc, lib } from "./app";
import type { Article } from "./db";
import { notePath } from "./notes";
import * as drive from "./onedrive";
import { shortVenue } from "./venues";

export const MAPS_FOLDER = "Maps";

type Side = "top" | "right" | "bottom" | "left";
interface CNode {
  id: string;
  type: "text" | "file" | "link" | "group";
  x: number;
  y: number;
  width: number;
  height: number;
  color?: string;
  text?: string;
  file?: string;
  url?: string;
  label?: string;
}
interface CEdge {
  id: string;
  fromNode: string;
  fromSide?: Side;
  toNode: string;
  toSide?: Side;
  toEnd?: "none" | "arrow";
  label?: string;
  color?: string;
}
interface Canvas {
  nodes: CNode[];
  edges: CEdge[];
}

// Obsidian's preset colours "1"–"6".
const PRESETS: Record<string, string> = { "1": "#e03131", "2": "#f08c00", "3": "#f2c200", "4": "#2f9e44", "5": "#1c7ed6", "6": "#7048e8" };
const colorOf = (c?: string) => (c ? PRESETS[c] ?? c : "");

let name = "";
let canvas: Canvas = { nodes: [], edges: [] };
let eTag = "";
let view = { x: 0, y: 0, k: 1 };
let selected: { kind: "node" | "edge"; id: string } | null = null;
let saveTimer: number | undefined;

const uid = () => crypto.randomUUID().replace(/-/g, "").slice(0, 16);

// ---------- Files ----------

const mapPath = (n: string) => `${MAPS_FOLDER}/${n}.canvas`;
const cacheKey = (n: string) => `map:${n}`;

async function loadMap(n: string): Promise<void> {
  name = n;
  try {
    const item = await drive.getItemOrNull(mapPath(n));
    if (!item) {
      canvas = { nodes: [], edges: [] };
      eTag = "";
      return;
    }
    const text = new TextDecoder().decode(await drive.downloadById(item.id));
    canvas = normalise(JSON.parse(text || "{}"));
    eTag = item.eTag;
    await set(cacheKey(n), { canvas, eTag });
  } catch {
    const cached = await get<{ canvas: Canvas; eTag: string }>(cacheKey(n));
    canvas = cached?.canvas ?? { nodes: [], edges: [] };
    eTag = cached?.eTag ?? "";
    setState("Offline: changes stay on this device");
  }
}

function normalise(c: Partial<Canvas>): Canvas {
  return { nodes: c.nodes ?? [], edges: c.edges ?? [] };
}

function scheduleSave() {
  setState("Unsaved");
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => void saveMap(), 1500);
}

async function saveMap(force = false) {
  window.clearTimeout(saveTimer);
  await set(cacheKey(name), { canvas, eTag });
  const bytes = new TextEncoder().encode(JSON.stringify(canvas, null, "\t"));
  try {
    const item = await drive.upload(mapPath(name), bytes, force || !eTag ? undefined : eTag);
    eTag = item.eTag;
    await set(cacheKey(name), { canvas, eTag });
    setState("Saved");
  } catch (err) {
    if (err instanceof drive.ConflictError) {
      setState("Changed elsewhere");
      const keep = $("map-conflict");
      keep.hidden = false;
      keep.innerHTML = `This map was changed somewhere else (Obsidian or another device).
        <button class="small" id="mc-mine">Keep mine</button> <button class="small ghost" id="mc-theirs">Load theirs</button>`;
      $("mc-mine").onclick = () => ((keep.hidden = true), void saveMap(true));
      $("mc-theirs").onclick = async () => ((keep.hidden = true), await loadMap(name), render());
    } else setState("Saved on this device only");
  }
}

function setState(t: string) {
  const el = document.getElementById("map-state");
  if (el) el.textContent = t;
}

// ---------- Opening ----------

export async function openMaps(): Promise<void> {
  $("maps").hidden = false;
  document.body.classList.add("viewing");
  $("maps-body").innerHTML = `<p class="muted center">Loading your maps…</p>`;
  let files: { name: string; lastModified: string }[] = [];
  try {
    files = (await drive.listFolder(MAPS_FOLDER)).filter((f) => f.name.endsWith(".canvas"));
  } catch {
    /* offline: only "new" */
  }
  files.sort((a, b) => b.lastModified.localeCompare(a.lastModified));
  $("maps-title").textContent = "Mind maps";
  $("maps-tools").hidden = true;
  $("maps-body").innerHTML = `
    <div class="map-list">
      <form id="map-new" class="row"><input id="map-new-name" placeholder="New map name, e.g. Time series LLMs" required /><button>Create</button></form>
      <ul>${files
        .map((f) => `<li><button class="hit" data-map="${esc(f.name.replace(/\.canvas$/, ""))}"><span class="title">${esc(f.name.replace(/\.canvas$/, ""))}</span>
          <span class="meta">changed ${new Date(f.lastModified).toLocaleString()}</span></button></li>`)
        .join("")}</ul>
      ${files.length ? "" : `<p class="muted">No maps yet. Maps are saved in ${MAPS_FOLDER}/ and open in Obsidian too.</p>`}
    </div>`;
  $("maps-body").querySelectorAll<HTMLButtonElement>("[data-map]").forEach((b) => (b.onclick = () => void openMap(b.dataset.map!)));
  ($("map-new") as HTMLFormElement).onsubmit = (e) => {
    e.preventDefault();
    const n = ($("map-new-name") as HTMLInputElement).value.trim().replace(/[\\/:*?"<>|]+/g, " ");
    if (n) void openMap(n);
  };
}

export async function openMap(n: string): Promise<void> {
  $("maps").hidden = false;
  document.body.classList.add("viewing");
  $("maps-title").textContent = n;
  $("maps-tools").hidden = false;
  $("maps-body").innerHTML = `<p class="muted center">Opening…</p>`;
  await loadMap(n);
  $("maps-body").innerHTML = `
    <div id="map-conflict" class="warn floating" hidden></div>
    <div id="map-stage" tabindex="0">
      <svg id="map-edges"><defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
        <path d="M0,0 L10,5 L0,10 z" fill="#7B8E9D"/></marker></defs><g id="map-edge-g"></g></svg>
      <div id="map-world"></div>
    </div>
    <div id="map-search" class="card floating" hidden>
      <input id="map-search-q" placeholder="Find a paper to add…" />
      <ul class="hits" id="map-search-hits"></ul>
    </div>`;
  fitView();
  render();
  setState(eTag ? "Saved" : "New map");
  bindStage();
}

function closeMaps() {
  if (name) void saveMap();
  name = "";
  $("maps").hidden = true;
  document.body.classList.remove("viewing");
}

$("maps-close").onclick = closeMaps;
$("maps-back").onclick = () => {
  if (name) void saveMap();
  name = "";
  void openMaps();
};

// ---------- Rendering ----------

function fitView() {
  const stage = $("map-stage");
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

function paperFor(file?: string): Article | undefined {
  const key = file?.match(/([^/]+)\.md$/)?.[1];
  if (!key) return undefined;
  return lib().search({ text: key, limit: 20 }).find((a) => a.citekey === key);
}

function nodeHtml(n: CNode): string {
  const sel = selected?.kind === "node" && selected.id === n.id ? " selected" : "";
  const color = colorOf(n.color);
  const style = `left:${n.x}px;top:${n.y}px;width:${n.width}px;height:${n.height}px;${color ? `--node:${color};` : ""}`;
  let inner = "";
  if (n.type === "group") {
    inner = `<div class="group-label">${esc(n.label ?? "Group")}</div>`;
  } else if (n.type === "text") {
    inner = `<div class="text">${esc(n.text ?? "").replace(/\n/g, "<br>")}</div>`;
  } else if (n.type === "file") {
    const a = paperFor(n.file);
    inner = a
      ? `<div class="paper" data-status="${a.read}"><div class="title">${esc(a.title)}</div>
           <div class="meta">${esc(shortVenue(a.venue))} ${a.year ?? ""} · ${esc(a.citekey)}</div></div>`
      : `<div class="text muted">${esc(n.file ?? "")}</div>`;
  } else if (n.type === "link") {
    inner = `<div class="text"><a href="${esc(n.url)}" target="_blank" rel="noopener">${esc(n.url)}</a></div>`;
  }
  const handles = n.type === "group" ? "" : (["top", "right", "bottom", "left"] as Side[]).map((s) => `<span class="handle ${s}" data-side="${s}"></span>`).join("");
  return `<div class="node ${n.type}${sel}" data-id="${esc(n.id)}" style="${style}">${inner}${handles}<span class="resize"></span></div>`;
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

function render() {
  const world = document.getElementById("map-world");
  if (!world) return;
  const t = `translate(${view.x}px,${view.y}px) scale(${view.k})`;
  world.style.transform = t;
  $("map-edge-g").setAttribute("transform", `translate(${view.x},${view.y}) scale(${view.k})`);
  // Groups first so they sit behind the cards.
  world.innerHTML = [...canvas.nodes].sort((a, b) => Number(b.type === "group") - Number(a.type === "group")).map(nodeHtml).join("");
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

function bindStage() {
  const stage = $("map-stage");
  const pointers = new Map<number, { x: number; y: number }>();
  let action:
    | { kind: "pan"; sx: number; sy: number; vx: number; vy: number }
    | { kind: "move"; ids: string[]; sx: number; sy: number; start: Map<string, [number, number]> }
    | { kind: "resize"; id: string; sx: number; sy: number; w: number; h: number }
    | { kind: "link"; from: string; side: Side; line: SVGPathElement }
    | { kind: "pinch"; d: number; k: number; cx: number; cy: number; vx: number; vy: number }
    | null = null;
  let moved = false;
  let lastTap = { t: 0, x: 0, y: 0 };

  stage.onpointerdown = (e) => {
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
    if (t.classList.contains("handle") && nodeEl) {
      const line = document.createElementNS("http://www.w3.org/2000/svg", "path");
      line.setAttribute("class", "drawing");
      $("map-edge-g").appendChild(line);
      action = { kind: "link", from: nodeEl.dataset.id!, side: t.dataset.side as Side, line };
    } else if (t.classList.contains("resize") && nodeEl) {
      const n = canvas.nodes.find((x) => x.id === nodeEl.dataset.id)!;
      action = { kind: "resize", id: n.id, sx: e.clientX, sy: e.clientY, w: n.width, h: n.height };
    } else if (nodeEl) {
      const n = canvas.nodes.find((x) => x.id === nodeEl.dataset.id)!;
      select({ kind: "node", id: n.id });
      // Moving a group moves what is inside it.
      const ids = [n.id, ...(n.type === "group" ? inside(n).map((c) => c.id) : [])];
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
    if (Math.abs(dx) + Math.abs(dy) > 3) moved = true;
    if (action.kind === "pan") {
      view.x = action.vx + dx;
      view.y = action.vy + dy;
      render();
    } else if (action.kind === "pinch" && pointers.size === 2) {
      const [p1, p2] = [...pointers.values()];
      const k = Math.min(3, Math.max(0.15, action.k * (Math.hypot(p1.x - p2.x, p1.y - p2.y) / action.d)));
      const r = stage.getBoundingClientRect();
      const cx = action.cx - r.left;
      const cy = action.cy - r.top;
      view = { k, x: cx - ((cx - action.vx) * k) / action.k, y: cy - ((cy - action.vy) * k) / action.k };
      render();
    } else if (action.kind === "move") {
      for (const id of action.ids) {
        const n = canvas.nodes.find((x) => x.id === id)!;
        const [x0, y0] = action.start.get(id)!;
        n.x = Math.round(x0 + dx / view.k);
        n.y = Math.round(y0 + dy / view.k);
      }
      render();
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
    // Double tap / double click.
    if (!moved && e.pointerType !== "mouse") {
      const now = Date.now();
      if (now - lastTap.t < 350 && Math.abs(e.clientX - lastTap.x) < 20 && Math.abs(e.clientY - lastTap.y) < 20) {
        onDouble(e.clientX, e.clientY);
        lastTap.t = 0;
      } else lastTap = { t: now, x: e.clientX, y: e.clientY };
    }
  };

  stage.ondblclick = (e) => onDouble(e.clientX, e.clientY);

  stage.onwheel = (e) => {
    e.preventDefault();
    const r = stage.getBoundingClientRect();
    const cx = e.clientX - r.left;
    const cy = e.clientY - r.top;
    if (e.ctrlKey || e.metaKey) {
      // Pinch on a trackpad, or Ctrl + wheel: zoom around the pointer.
      const k = Math.min(3, Math.max(0.15, view.k * Math.exp(-e.deltaY / 200)));
      view = { k, x: cx - ((cx - view.x) * k) / view.k, y: cy - ((cy - view.y) * k) / view.k };
    } else {
      view.x -= e.deltaX;
      view.y -= e.deltaY;
    }
    render();
  };

  stage.onkeydown = (e) => {
    if ((e.key === "Delete" || e.key === "Backspace") && selected && !(e.target as HTMLElement).closest("textarea,input")) {
      e.preventDefault();
      removeSelected();
    }
  };
}

function inside(g: CNode): CNode[] {
  return canvas.nodes.filter((n) => n !== g && n.x >= g.x && n.y >= g.y && n.x + n.width <= g.x + g.width && n.y + n.height <= g.y + g.height);
}

function select(s: typeof selected) {
  selected = s;
  render();
  $("map-delete").hidden = !s;
  $("map-color").hidden = !s;
}

function removeSelected() {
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

/** Double click: on a card, edit it or open the paper; on an edge, label it; elsewhere, add a text card. */
function onDouble(clientX: number, clientY: number) {
  const [x, y] = toWorld(clientX, clientY);
  const n = nodeAt(x, y);
  if (n?.type === "file") {
    const a = paperFor(n.file);
    if (a) void import("./reader").then((r) => r.openPaper(a));
    return;
  }
  if (n) return editNode(n);
  const edgeId = selected?.kind === "edge" ? selected.id : null;
  if (edgeId) return editEdge(edgeId);
  const node: CNode = { id: uid(), type: "text", x: Math.round(x - 130), y: Math.round(y - 40), width: 260, height: 80, text: "" };
  canvas.nodes.push(node);
  scheduleSave();
  render();
  editNode(node);
}

function editNode(n: CNode) {
  const el = $("map-world").querySelector<HTMLElement>(`[data-id="${CSS.escape(n.id)}"]`);
  if (!el) return;
  const field = n.type === "group" ? "label" : "text";
  const ta = document.createElement("textarea");
  ta.className = "node-edit";
  ta.value = (n as any)[field] ?? "";
  el.appendChild(ta);
  ta.focus();
  ta.onpointerdown = (e) => e.stopPropagation();
  ta.onblur = () => {
    (n as any)[field] = ta.value;
    if (n.type === "text" && !ta.value.trim()) canvas.nodes = canvas.nodes.filter((x) => x !== n);
    scheduleSave();
    render();
  };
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

export function addPaper(a: Article) {
  const [x, y] = centre();
  const jitter = () => Math.round((Math.random() - 0.5) * 120);
  canvas.nodes.push({ id: uid(), type: "file", file: notePath(a.citekey), x: Math.round(x - 150) + jitter(), y: Math.round(y - 50) + jitter(), width: 300, height: 100 });
  scheduleSave();
  render();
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

$("map-add-text").onclick = () => {
  const [x, y] = centre();
  const node: CNode = { id: uid(), type: "text", x: Math.round(x - 130), y: Math.round(y - 40), width: 260, height: 80, text: "" };
  canvas.nodes.push(node);
  render();
  editNode(node);
};

$("map-add-group").onclick = () => {
  const [x, y] = centre();
  canvas.nodes.push({ id: uid(), type: "group", label: "Group", x: Math.round(x - 300), y: Math.round(y - 200), width: 600, height: 400 });
  scheduleSave();
  render();
};

$("map-delete").onclick = removeSelected;
$("map-fit").onclick = () => (fitView(), render());

$("map-color").onchange = () => {
  const value = ($("map-color") as HTMLSelectElement).value;
  if (!selected) return;
  const target = selected.kind === "node" ? canvas.nodes.find((n) => n.id === selected!.id) : canvas.edges.find((e) => e.id === selected!.id);
  if (target) target.color = value || undefined;
  ($("map-color") as HTMLSelectElement).value = "";
  scheduleSave();
  render();
};
