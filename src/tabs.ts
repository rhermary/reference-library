// What is open: papers, maps and notes, each in a tab at the top of the window. The first tab is
// always there: it holds the pages of the sidebar (Today, Library, Dailies, a project…).
//
// There is one reader, one map view and one Notes page. A tab says what they show and where it was
// left. The reader covers the rest, so a map or a note stays as it is `under` a paper.

import { $, app, esc, lib } from "./app";
import { get, set } from "./cache";
import type { Article } from "./db";
import { icon, type IconName } from "./icons";
import { dayOf, nameOf } from "./pages";
import { asPaper } from "./reviewfiles";
import { asScratchPaper, isScratchKey } from "./scratchnotes";
import type { Place } from "./viewer";

const KEY = "tabs";

export interface Tab {
  id: string;
  kind: "paper" | "map" | "note";
  title: string;
  /** Of a paper. */
  citekey?: string;
  /** Of a map or a note, or the PDF of Scratch. */
  path?: string;
  /** Where a paper was left. */
  place?: Place;
  /** Of a note only looked at: the next note opened takes this tab. At most one tab has it. */
  preview?: boolean;
}

/** A page of the first tab. */
interface Main {
  page: "today" | "library" | "scratch" | "project" | "dailies" | "notes" | "reviews" | "calendar";
  /** Of Scratch, the project's name or the day. */
  of: string;
  scroll: number;
}

let list: Tab[] = [];
/** The tab on screen, and the map or note tab that is there without the reader over it. null is the first tab. */
let active: string | null = null;
let under: string | null = null;
/** The tabs in the order they were used, the present one last. */
let recent: (string | null)[] = [null];
/** The page of the first tab, while the Notes page shows the note of another tab in its place. */
let main: Main | null = null;
let drawn = "";

export const paperTab = (a: Article): Tab =>
  // The title of a PDF in Scratch changes once its paper is found.
  isScratchKey(a.citekey)
    ? { id: `paper:${a.citekey}`, kind: "paper", title: a.title, citekey: a.citekey, path: a.pdf_path! }
    : { id: `paper:${a.citekey}|${a.title}`, kind: "paper", title: a.title, citekey: a.citekey };
export const fileTab = (kind: "map" | "note", path: string): Tab => ({
  id: `${kind}:${path}`,
  kind,
  title: path.slice(path.lastIndexOf("/") + 1).replace(/\.(canvas|md)$/i, ""),
  path,
});

const find = (id: string | null) => list.find((t) => t.id === id);
export const activeTab = (): Tab | undefined => find(active);

function articleOf(t: Tab): Article | undefined {
  if (isScratchKey(t.citekey)) return app.store ? asScratchPaper({ id: t.citekey!.slice(t.citekey!.indexOf(":") + 1), path: t.path! }, t.title) : undefined;
  return lib().get(t.citekey!, t.title) ?? lib().reviews().map(asPaper).find((p) => p.citekey === t.citekey);
}

function save(): void {
  void set(KEY, list);
}

function use(id: string | null): void {
  active = id;
  recent = [...recent.filter((x) => x !== id), id];
}

// ---------- The first tab ----------

function currentMain(): Main {
  const page = app.openWriting ?? (app.openToday ? "today" : app.openProject !== null ? "project" : app.openTopic !== null ? "scratch" : app.openReviews ? "reviews" : app.calendarOpen ? "calendar" : "library");
  return { page, of: (page === "project" ? app.openProject : page === "scratch" ? app.openTopic : page === "dailies" ? app.dailyDay() : "") ?? "", scroll: window.scrollY };
}

/** Call before the Notes page takes the place of the page of the first tab. */
export function keepMain(): void {
  main ??= currentMain();
}

/** Go to the first tab, for a page that is about to be shown there. */
export function toMain(): void {
  app.leavePaper();
  if (app.openMapPath !== null) void app.closeMap();
  if (under !== null || main) app.leaveNote();
  main = null;
  under = null;
  use(null);
  drawTabs();
}

/** Take the map or the note away, back to the page of the first tab. */
function showMain(): void {
  const back = main;
  main = null;
  under = null;
  if (app.openMapPath !== null) void app.closeMap();
  if (!back) return;
  app.showTopic(null);
  if (back.page === "today") app.showToday(true);
  if (back.page === "project") app.showProject(back.of);
  if (back.page === "scratch") app.showTopic(back.of);
  if (back.page === "reviews") app.showReviews(true);
  if (back.page === "calendar") app.showCalendar(true);
  if (back.page === "notes") app.showWriting("notes");
  if (back.page === "dailies") app.showWriting("dailies", back.of);
  window.scrollTo({ top: back.scroll });
}

// ---------- Opening, changing and closing ----------

/** Something is being shown: give it a tab, or go to the one it has. With `replace` the present tab is closed: only for a paper just read.
 *  A note with `preview` takes the tab of the one looked at before it. */
export function opened(tab: Tab, replace = false): void {
  if (tab.kind !== "paper") {
    app.leavePaper();
    if (!$("screen").hidden) $("screen-close").click();
  }
  // Only looked at: the next note takes its tab.
  const looked = tab.kind === "note" && !find(tab.id) ? list.find((t) => t.preview) : undefined;
  const before = looked ? looked.id : active;
  const at = list.findIndex((t) => t.id === before);
  const known = list.findIndex((t) => t.id === tab.id);
  const instead = (replace || !!looked) && at >= 0 && before !== tab.id;
  if (known >= 0) {
    if (tab.kind === "paper") Object.assign(list[known], tab);
    if (instead) list.splice(at, 1);
  } else if (instead) list[at] = tab;
  else list.splice(at < 0 ? list.length : at + 1, 0, tab);
  if (instead) recent = recent.filter((id) => id !== before);
  if (tab.kind === "note") {
    keepMain();
    if (app.openMapPath !== null) void app.closeMap();
  }
  if (tab.kind !== "paper") under = tab.id;
  use(tab.id);
  save();
  drawTabs();
}

/** The tab stays, whatever is opened next. */
export function keep(id: string | null): void {
  const tab = find(id);
  if (!tab?.preview) return;
  delete tab.preview;
  save();
  drawTabs();
}

export async function activate(id: string | null): Promise<void> {
  const tab = find(id);
  if (!tab) {
    app.leavePaper();
    use(null);
    showMain();
    return drawTabs();
  }
  if (tab.kind === "map") return (await import("./maps")).openMap(tab.path!);
  if (tab.kind === "note") return app.showNote(tab.path!);
  const a = articleOf(tab);
  // Not in the library any more.
  if (!a) return close(tab.id);
  await (await import("./reader")).openPaper(a);
}

/** Leave the paper on screen for what is under it. Its tab stays. */
export function toUnder(): void {
  app.leavePaper();
  use(under);
  drawTabs();
}

export async function close(id: string | null): Promise<void> {
  const tab = find(id);
  if (!tab) return;
  list = list.filter((t) => t !== tab);
  recent = recent.filter((x) => x !== id);
  save();
  if (tab.kind === "paper") app.closePaper(tab.id);
  const next = active === id ? (recent[recent.length - 1] ?? null) : active;
  // Another map or note takes its place by itself.
  if (under === id && (active !== id || !["map", "note"].includes(find(next)?.kind ?? ""))) showMain();
  if (active === id) await activate(next);
  drawTabs();
}

/** A file was renamed or moved. */
export function moved(from: string, tab: Tab): void {
  list = list.map((t) => (t.id === from ? tab : t));
  recent = recent.map((id) => (id === from ? tab.id : id));
  if (active === from) active = tab.id;
  if (under === from) under = tab.id;
  save();
  drawTabs();
}

/** What was open in this tab is now something else, which may have a tab already. */
export function replaced(from: string, tab: Tab): void {
  if (!find(from)) return;
  if (from !== tab.id && find(tab.id)) return void close(from);
  moved(from, tab);
}

export function setPlace(id: string, place: Place): void {
  const tab = find(id);
  if (!tab) return;
  tab.place = place;
  save();
}

export function placeOf(id: string): Place | undefined {
  return find(id)?.place;
}

// ---------- Starting ----------

/** The tabs of the last time. The app still starts on its first page. */
export async function restoreTabs(): Promise<void> {
  const last = (await get<Tab[]>(KEY).catch(() => undefined)) ?? [];
  const now = new Set(list.map((t) => t.id));
  if (list.some((t) => t.preview)) for (const t of last) delete t.preview;
  list = [...last.filter((t) => !now.has(t.id) && (t.kind === "paper" ? articleOf(t) : app.store)), ...list];
  drawTabs();
}

const pruned = new Set<string>();

/** Once, when the files are known: forget the tabs of those deleted on another device. */
export function prune(kind: "map" | "note", paths: string[]): void {
  if (pruned.has(kind)) return;
  pruned.add(kind);
  const there = new Set(paths);
  const kept = list.filter((t) => t.kind !== kind || t.id === active || t.id === under || there.has(t.path!));
  if (kept.length === list.length) return;
  list = kept;
  recent = recent.filter((id) => id === null || find(id));
  save();
  drawTabs();
}

/** The PDFs in Scratch are known: their tabs follow them, and those of PDFs that are gone are closed. */
export function pruneScratch(pdfs: { id: string; path: string }[]): void {
  for (const t of list.filter((x) => isScratchKey(x.citekey))) {
    const f = pdfs.find((p) => t.id === `paper:scratch:${p.id}`);
    if (f) t.path = f.path;
    else if (t.id !== active) void close(t.id);
  }
  save();
}

// ---------- The bar ----------

const PAGES: Record<Main["page"], [IconName, string]> = {
  today: ["today", "Today"],
  library: ["library", "Library"],
  scratch: ["inbox", "Scratch"],
  project: ["project", "Project"],
  dailies: ["dailies", "Dailies"],
  notes: ["notes", "Notes"],
  reviews: ["reviews", "Reviews"],
  calendar: ["dailies", "Calendar"],
};
/** Room for a tab, in pixels (the widths in style.css). */
const PAGE_WIDTH = 150;
const MAP_WIDTH = 165;
const DOC_WIDTH = 165;
const MORE_WIDTH = 75;
const NARROW = 480;
const ICONS: Record<Tab["kind"], IconName> = { paper: "paper", map: "map", note: "notes" };

export function drawTabs(): void {
  // Another page took the place of the note by itself, for example after dropping PDFs.
  if (find(under)?.kind === "note" && app.openMapPath === null && app.openWriting !== "notes") {
    if (active === under) use(null);
    under = null;
    main = null;
  }
  const { page, of } = main ?? currentMain();
  const [name, label] = PAGES[page];
  const bar = $("open-tabs");
  const { places, docs, hidden } = split(bar.clientWidth);
  const tab = (id: string | null, sign: IconName, title: string, preview = false) =>
    `<li class="${id === active ? "on" : ""} ${preview ? "preview" : ""}"><button data-tab="${esc(id)}" title="${esc(title)}${preview ? " (preview: click to keep this tab)" : ""}" ${id === active ? 'aria-current="page"' : ""}>${icon(sign)}<span>${esc(title)}</span></button>${
      id ? `<button data-close-tab="${esc(id)}" aria-label="Close ${esc(title)}">✕</button>` : ""
    }</li>`;
  const row = (t: Tab) => tab(t.id, t.kind === "note" && dayOf(nameOf(t.path!)) ? "dailies" : ICONS[t.kind], t.title, t.preview);
  const html = `<ul class="places" aria-label="Pages and maps">${tab(null, name, (page === "project" && of) || label)}${places.map(row).join("")}</ul>
    ${docs.length ? `<ul class="docs" aria-label="Papers and notes">${docs.map(row).join("")}</ul>` : ""}
    ${list.length > 1 ? `<button id="tabs-more" class="small ghost" popovertarget="tabs-menu" aria-label="All open tabs${hidden ? `, ${hidden} not shown` : ""}">${hidden ? `+${hidden}` : ""}<i></i></button>` : ""}`;
  const group = (title: string, tabs: Tab[]) => (tabs.length ? `<h3>${title}</h3><ul>${tabs.map(row).join("")}</ul>` : "");
  const menu =
    group("Maps", list.filter((t) => t.kind === "map")) +
    group("Papers", list.filter((t) => t.kind === "paper")) +
    group("Notes", list.filter((t) => t.kind === "note")) +
    (list.some(isDoc) ? `<button class="small ghost" data-close-docs>Close all papers and notes</button>` : "");
  if (html + menu === drawn) return;
  drawn = html + menu;
  const focused = bar.contains(document.activeElement);
  bar.innerHTML = html;
  $("tabs-menu").innerHTML = menu;
  if (list.length < 2) $("tabs-menu").hidePopover();
  if (focused) bar.querySelector<HTMLElement>("[aria-current]")?.focus({ preventScroll: true });
}

const isDoc = (t: Tab) => t.kind !== "map";

/** The tabs there is room for, in two groups. The ones used longest ago are left to the menu. */
function split(width: number): { places: Tab[]; docs: Tab[]; hidden: number } {
  const last = [...list].sort((a, b) => recent.lastIndexOf(b.id) - recent.lastIndexOf(a.id));
  const maps = last.filter((t) => !isDoc(t));
  const papers = last.filter(isDoc);
  const room = width - PAGE_WIDTH - MORE_WIDTH;
  // On a phone, only the present one.
  const narrow = width < NARROW;
  const nMaps = narrow ? Number(maps[0]?.id === active) : Math.min(maps.length, Math.max(1, Math.floor((room * (papers.length ? 0.4 : 1)) / MAP_WIDTH)));
  const nDocs = narrow ? Number(!!papers.length && (papers[0].id === active || active === null)) : Math.max(1, Math.floor((room - nMaps * MAP_WIDTH) / DOC_WIDTH));
  const shown = new Set([...maps.slice(0, nMaps), ...papers.slice(0, nDocs)]);
  // In the order they were opened.
  const places = list.filter((t) => shown.has(t) && !isDoc(t));
  const docs = list.filter((t) => shown.has(t) && isDoc(t));
  return { places, docs, hidden: list.length - shown.size };
}

async function closeDocs(): Promise<void> {
  const place = [...recent].reverse().find((id) => id === null || find(id)?.kind === "map") ?? null;
  if (activeTab() && isDoc(activeTab()!)) await activate(place);
  for (const t of list.filter(isDoc)) await close(t.id);
}

export function initTabs(): void {
  const menu = $("tabs-menu");
  for (const box of [$("open-tabs"), menu]) {
    box.addEventListener("click", (e) => {
      const el = (e.target as HTMLElement).closest<HTMLElement>("[data-tab], [data-close-tab], [data-close-docs]");
      if (!el) return;
      document.body.classList.remove("nav-open");
      // Several can be closed from the menu.
      if (el.dataset.closeTab !== undefined) return void close(el.dataset.closeTab);
      menu.hidePopover();
      if (el.dataset.closeDocs !== undefined) return void closeDocs();
      const id = el.dataset.tab || null;
      keep(id);
      if (id !== active) void activate(id);
    });
    // The middle button closes a tab, as in a browser.
    box.addEventListener("mousedown", (e) => e.button === 1 && e.preventDefault());
    box.addEventListener("auxclick", (e) => {
      const id = (e.target as HTMLElement).closest("li")?.querySelector<HTMLElement>("[data-tab]")?.dataset.tab;
      if (e.button === 1 && id) void close(id);
    });
  }
  menu.addEventListener("beforetoggle", (e) => {
    if ((e as ToggleEvent).newState !== "open") return;
    const r = $("tabs-more").getBoundingClientRect();
    menu.style.top = `${r.bottom + 6}px`;
    menu.style.right = `${Math.max(8, Math.min(document.documentElement.clientWidth - r.right, document.documentElement.clientWidth - 340))}px`;
  });
  new ResizeObserver(() => !$("library").hidden && drawTabs()).observe($("open-tabs"));
}
