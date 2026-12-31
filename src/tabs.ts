// What is open: papers, maps and notes, each in a tab at the top of the window. The first tab is
// always there: it holds the pages of the sidebar (Today, Library, Dailies, a project…).
//
// There is one reader, one map view and one Notes page. A tab says what they show and where it was
// left. The reader covers the rest, so a map or a note stays as it is `under` a paper.

import { $, app, esc, lib } from "./app";
import { get, set } from "./cache";
import type { Article } from "./db";
import { icon, type IconName } from "./icons";
import { asPaper } from "./reviewfiles";
import type { Place } from "./viewer";

const KEY = "tabs";

export interface Tab {
  id: string;
  kind: "paper" | "map" | "note";
  title: string;
  /** Of a paper. */
  citekey?: string;
  /** Of a map or a note. */
  path?: string;
  /** Where a paper was left. */
  place?: Place;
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

export const paperTab = (a: Article): Tab => ({ id: `paper:${a.citekey}|${a.title}`, kind: "paper", title: a.title, citekey: a.citekey });
export const fileTab = (kind: "map" | "note", path: string): Tab => ({
  id: `${kind}:${path}`,
  kind,
  title: path.slice(path.lastIndexOf("/") + 1).replace(/\.(canvas|md)$/i, ""),
  path,
});

const find = (id: string | null) => list.find((t) => t.id === id);
export const activeTab = (): Tab | undefined => find(active);

function articleOf(t: Tab): Article | undefined {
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

/** Something is being shown: give it a tab, or the present tab with `replace`. */
export function opened(tab: Tab, replace = false): void {
  if (tab.kind !== "paper") {
    app.leavePaper();
    if (!$("screen").hidden) $("screen-close").click();
  }
  const before = active;
  const at = list.findIndex((t) => t.id === before);
  const known = list.findIndex((t) => t.id === tab.id);
  const instead = replace && at >= 0 && before !== tab.id;
  if (known >= 0) {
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
const ICONS: Record<Tab["kind"], IconName> = { paper: "paper", map: "project", note: "notes" };

export function drawTabs(): void {
  // Another page took the place of the note by itself, for example after dropping PDFs.
  if (find(under)?.kind === "note" && app.openMapPath === null && app.openWriting !== "notes") {
    if (active === under) use(null);
    under = null;
    main = null;
  }
  const { page, of } = main ?? currentMain();
  const [name, label] = PAGES[page];
  const tab = (id: string | null, sign: IconName, title: string, more: string) =>
    `<li ${id === active ? 'class="on"' : ""}><button data-tab="${esc(id)}" title="${esc(title)}" ${id === active ? 'aria-current="page"' : ""}>${icon(sign)}<span>${esc(title)}</span></button>${more}</li>`;
  const html =
    tab(null, name, (page === "project" && of) || label, "") +
    list.map((t) => tab(t.id, ICONS[t.kind], t.title, `<button data-close-tab="${esc(t.id)}" aria-label="Close ${esc(t.title)}">✕</button>`)).join("");
  if (html === drawn) return;
  drawn = html;
  const bar = $("open-tabs");
  const focused = bar.contains(document.activeElement);
  const left = bar.scrollLeft;
  bar.innerHTML = `<ul>${html}</ul>`;
  bar.scrollLeft = left;
  const on = bar.querySelector<HTMLElement>("[aria-current]");
  on?.parentElement!.scrollIntoView({ block: "nearest", inline: "nearest" });
  if (focused) on?.focus({ preventScroll: true });
}

export function initTabs(): void {
  const bar = $("open-tabs");
  bar.addEventListener("click", (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-tab], [data-close-tab]");
    if (!el) return;
    document.body.classList.remove("nav-open");
    if (el.dataset.closeTab !== undefined) return void close(el.dataset.closeTab);
    const id = el.dataset.tab || null;
    if (id !== active) void activate(id);
  });
  // The middle button closes a tab, as in a browser.
  bar.addEventListener("mousedown", (e) => e.button === 1 && e.preventDefault());
  bar.addEventListener("auxclick", (e) => {
    const id = (e.target as HTMLElement).closest("li")?.querySelector<HTMLElement>("[data-tab]")?.dataset.tab;
    if (e.button === 1 && id) void close(id);
  });
}
