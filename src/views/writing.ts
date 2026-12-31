// The Dailies and Notes tabs: a list on the left, the note on the right. On a phone, one then the other.

import { $, app, esc, lib, online } from "../app";
import { DailyNote, dayText } from "../dailynote";
import { localDay, utc } from "../dates";
import * as drive from "../drive";
import * as tabs from "../tabs";
import { dayTyped, searchDailies } from "../dailysearch";
import { icon } from "../icons";
import { NOTES_FOLDER, loadNote, removeNote, saveNote } from "../notes";
import { PageNote } from "../pagenote";
import type { Article } from "../db";
import { cleanName, dailies, dailyFiles, dailyPath, dayOf, fileUrl, firstWords, folderOf, freeDrawings, freeNotes, initPictures, isDrawing, isPaperNote, linkedFrom, nameOf, pageRemoved, pageSaved, pagesHooks, projectFolder, relink, resolve, retryPictures, searchPages, syncPages } from "../pages";

type Tab = "dailies" | "notes";
const MANY = 60;
const FOLDERS_KEY = "reference-library:open-folders";

let daily: DailyNote;
let page: PageNote;
/** The calendar is shown over the list of dailies. */
const CALENDAR_KEY = "reference-library:dailies-calendar";
let calendar = localStorage.getItem(CALENDAR_KEY) === "1";
/** How many dailies are listed; older ones follow on demand. */
let listed = MANY;
/** The month shown in the calendar. */
let month = localDay().slice(0, 7);
/** The field for a new note or a new name is open. */
let form: "new" | "rename" | null = null;
let openFolders = new Set<string>(JSON.parse(localStorage.getItem(FOLDERS_KEY) ?? "[]") as string[]);
let problem = "";

export function initWriting(): void {
  app.showWriting = showWriting;
  app.openNote = openLink;
  app.dailyDay = () => daily.day;
  app.showNote = showNote;
  app.leaveNote = leaveNote;
  pagesHooks.changed = changed;
  initPictures();
  const part = (tab: Tab, title: string, button: string) => `
    <div class="writing" data-tab="${tab}">
      <aside aria-label="${title}">
        <div class="writing-head"><h2>${title}</h2>${button}</div>
        <input type="search" placeholder="Search ${title.toLowerCase()}…" aria-label="Search ${title.toLowerCase()}" />
        <div class="writing-list"></div>
      </aside>
      <section class="card">
        <button class="small ghost writing-back" data-back>‹ ${title}</button>
        <div class="writing-note"></div>
        <div class="writing-links"></div>
      </section>
    </div>`;
  $("writing").innerHTML = part("dailies", "Dailies", `<div class="row"><button class="small ghost" data-calendar title="Calendar" aria-label="Calendar" aria-pressed="${calendar}">${icon("dailies")}</button><button class="small" data-today>Today</button></div>`) + part("notes", "Notes", `<div class="row"><button class="small ghost" data-new-drawing>+ Drawing</button><button class="small" data-new>+ Note</button></div>`);
  $("writing").querySelector<HTMLInputElement>("[data-tab=dailies] input")!.placeholder = "Words or a date: sept 2024";
  const onCite = (key: string) => void import("../notepopup").then((p) => p.openCited(key));
  daily = new DailyNote(box("dailies", ".writing-note"), { onCite, onText: () => renderLinks("dailies") }, (day) => {
    month = day.slice(0, 7);
    render();
    // Stepping through the days, the list follows.
    const list = box("dailies", ".writing-list");
    const on = list.querySelector<HTMLElement>("li [aria-current]");
    if (!on || list.scrollHeight <= list.clientHeight) return;
    const [r, l] = [on.getBoundingClientRect(), list.getBoundingClientRect()];
    if (r.top < l.top || r.bottom > l.bottom) list.scrollTop += r.top - l.top - l.height / 3;
  });
  page = new PageNote(box("notes", ".writing-note"), { onCite, onText: () => renderLinks("notes"), tools: `<button class="small ghost" data-rename>Rename</button><button class="small ghost" data-delete>Delete</button>` });
  $("writing").addEventListener("click", (e) => void onClick(e));
  $("writing").addEventListener("input", (e) => (e.target as HTMLElement).matches("input[type=search]") && renderList());
  // Enter opens the first one found.
  $("writing").addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing || !(e.target as HTMLElement).matches("input[type=search]") || !app.openWriting || !query(app.openWriting)) return;
    box(app.openWriting, ".writing-list").querySelector<HTMLElement>("li button")?.click();
  });
  $("writing").addEventListener("submit", (e) => {
    e.preventDefault();
    void onSubmit(e.target as HTMLFormElement);
  });
  $("writing").addEventListener(
    "toggle",
    (e) => {
      const d = e.target as HTMLDetailsElement;
      if (d.dataset.folder === undefined || query("notes")) return;
      d.open ? openFolders.add(d.dataset.folder) : openFolders.delete(d.dataset.folder);
      localStorage.setItem(FOLDERS_KEY, JSON.stringify([...openFolders]));
    },
    true,
  );
  // Links to notes and files, wherever a note is shown.
  document.addEventListener("click", (e) => {
    const img = (e.target as Element).closest?.<HTMLElement>("img.drawing[data-file]");
    if (img) return void import("../drawing").then((d) => d.openShown(img.dataset.file!, img.closest<HTMLElement>("[data-note-path]")?.dataset.notePath ?? ""));
    const a = (e.target as Element).closest?.<HTMLElement>("a[data-note], a[data-file]");
    if (!a) return;
    e.preventDefault();
    const from = a.closest<HTMLElement>("[data-note-path]")?.dataset.notePath ?? "";
    if (a.dataset.note) openLink(a.dataset.note, from);
    else void openFile(a.dataset.file!, from);
  });
}

const box = (tab: Tab, sel: string) => $("writing").querySelector<HTMLElement>(`[data-tab="${tab}"] ${sel}`)!;
const query = (tab: Tab) => ($("writing").querySelector<HTMLInputElement>(`[data-tab="${tab}"] input[type=search]`)?.value ?? "").trim();
/** On a phone: show the note, or the list. */
function alone(on: boolean): void {
  $("writing").querySelector('[data-tab="notes"]')!.classList.toggle("alone", on);
  if (on === app.dailyTab) return;
  app.dailyTab = on;
  app.navChanged();
}
const reading = (tab: Tab, on: boolean) => $("writing").querySelector(`[data-tab="${tab}"]`)!.classList.toggle("reading", on);

function showWriting(tab: Tab | null, day?: string): void {
  if (tab === app.openWriting) return;
  if (app.openWriting === "dailies") void daily.leave();
  if (app.openWriting === "notes") closePage();
  app.openWriting = tab;
  $("library").classList.toggle("on-writing", tab !== null);
  app.navChanged();
  if (!tab) return;
  form = null;
  problem = "";
  for (const el of $("writing").querySelectorAll<HTMLElement>("[data-tab]")) el.hidden = el.dataset.tab !== tab;
  reading(tab, false);
  render();
  window.scrollTo({ top: 0 });
  if (tab === "dailies") {
    listed = MANY;
    if (day) void openDay(day);
    else void saved.then(() => app.openWriting === "dailies" && daily.start());
    reading(tab, !!day);
  } else alone(false);
  void refreshPages();
}

/** Look for notes written on another device. */
export async function refreshPages(): Promise<void> {
  if (!online()) return;
  await syncPages()
    .then(() => tabs.prune("note", [...freeNotes(), ...dailyFiles()]))
    .catch(() => undefined);
}

function changed(): void {
  retryPictures();
  app.projectChanged();
  if (app.openWriting) render();
}

function render(): void {
  renderList();
  renderLinks(app.openWriting);
}

function renderList(): void {
  const tab = app.openWriting;
  if (!tab) return;
  const list = box(tab, ".writing-list");
  // Keep a name being typed.
  const typing = list.querySelector<HTMLInputElement>("form input");
  const typed = typing?.value;
  const focused = typing && typing === document.activeElement;
  list.innerHTML = tab === "dailies" ? dailiesHtml() : notesHtml();
  const input = list.querySelector<HTMLInputElement>("form input");
  if (input && typed !== undefined) input.value = typed;
  if (focused) input?.focus();
}

const row = (path: string, title: string, more: string, on: boolean) =>
  `<li><button data-path="${esc(path)}" class="${on ? "on" : ""}" ${on ? 'aria-current="true"' : ""}><span class="title">${esc(title)}</span>${more ? `<span class="muted">${esc(more)}</span>` : ""}</button></li>`;

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

/** Files in their folders, as in Obsidian. `shown` opens a folder that the person didn't open. */
function tree(all: string[], folder: string, shown: (folder: string) => boolean, item: (path: string) => string): string {
  const inside = all.filter((p) => p.startsWith(`${folder}/`));
  const folders = [...new Set(inside.map((p) => p.slice(folder.length + 1)).filter((p) => p.includes("/")).map((p) => p.slice(0, p.indexOf("/"))))]
    // The last year first.
    .sort((a, b) => (/^\d{4}$/.test(a) && /^\d{4}$/.test(b) ? byName(b, a) : byName(a, b)));
  const notes = inside.filter((p) => folderOf(p) === folder).sort((a, b) => byName(nameOf(a), nameOf(b)));
  return (
    folders
      .map((f) => {
        const path = `${folder}/${f}`;
        const auto = !openFolders.has(path) && shown(path);
        return `<details data-folder="${esc(path)}" ${auto ? "data-auto" : ""} ${auto || openFolders.has(path) ? "open" : ""}><summary>${esc(f)} <span class="muted">${inside.filter((p) => p.startsWith(`${path}/`)).length}</span></summary>${tree(inside, path, shown, item)}</details>`;
      })
      .join("") + (notes.length ? `<ul>${notes.map(item).join("")}</ul>` : "")
  );
}

// ---------- Dailies ----------

const shortDay = (d: string, year = false) => new Date(utc(d)).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: year ? "numeric" : undefined, timeZone: "UTC" });

const monthText = (d: string) => new Date(utc(`${d.slice(0, 7)}-01`)).toLocaleDateString(undefined, { month: "long", year: "numeric", timeZone: "UTC" });

function dailiesHtml(): string {
  const all = dailies();
  const q = query("dailies");
  const top = calendar ? calendarHtml(all) : "";
  if (q) {
    const hits = searchDailies(q);
    const typed = dayTyped(q);
    // Any day can be opened by typing it, written or not.
    const blank = typed && !all.has(typed) ? `<ul><li><button data-day="${typed}"><span class="title">${esc(shortDay(typed, true))}</span><span class="muted">Nothing written. Click to write.</span></button></li></ul>` : "";
    return top + blank + (hits.length ? `<ul>${hits.slice(0, MANY).map((h) => row(h.path, shortDay(h.day, true), h.snippet, h.day === daily.day)).join("")}</ul>${more(hits.length)}` : blank ? "" : `<p class="muted">No daily note has this date or these words.</p>`);
  }
  const days = [...all.keys()].sort().reverse();
  // As far as the open one.
  const many = Math.max(listed, daily.day ? days.indexOf(daily.day) + 1 : 0);
  let html = "";
  let of = "";
  for (const d of days.slice(0, many)) {
    if (d.slice(0, 7) !== of) html += `${of ? "</ul>" : ""}<h3>${esc(monthText(d))}</h3><ul>`;
    of = d.slice(0, 7);
    html += row(all.get(d)!, new Date(utc(d)).toLocaleDateString(undefined, { weekday: "long", day: "numeric", timeZone: "UTC" }), firstWords(all.get(d)!), d === daily.day);
  }
  if (of) html += "</ul>";
  // Files that aren't of a day.
  const others = dailyFiles().filter((p) => ![...all.values()].includes(p)).sort(byName);
  return `${top}${html || `<p class="muted">Nothing written yet.</p>`}
    ${days.length > many ? `<button class="link" data-older>Show older, ${days.length - many} more</button>` : ""}
    ${others.length ? `<h3>Other files</h3><ul>${others.map((p) => row(p, nameOf(p), firstWords(p), false)).join("")}</ul>` : ""}`;
}

function calendarHtml(all: Map<string, string>): string {
  const first = utc(`${month}-01`);
  const blank = (new Date(first).getUTCDay() + 6) % 7;
  const [y, m] = month.split("-").map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const today = localDay();
  const cells = Array.from({ length: days }, (_, i) => {
    const d = `${month}-${String(i + 1).padStart(2, "0")}`;
    const has = all.has(d);
    return `<button data-day="${d}" class="${has ? "has" : ""} ${d === today ? "today" : ""}" ${d === daily.day ? 'aria-current="date"' : ""} aria-label="${esc(dayText(d))}${has ? ", written" : ""}">${i + 1}</button>`;
  }).join("");
  return `
    <div class="month-head"><button class="small ghost" data-month="-1" aria-label="Previous month">‹</button>
      <b>${esc(monthText(month))}</b>
      <button class="small ghost" data-month="1" aria-label="Next month">›</button></div>
    <div class="month">${["M", "T", "W", "T", "F", "S", "S"].map((d) => `<span>${d}</span>`).join("")}${"<i></i>".repeat(blank)}${cells}</div>`;
}

const more = (n: number) => (n > MANY ? `<p class="muted">Showing the first ${MANY} of ${n}. Add a word to find fewer.</p>` : "");

// ---------- Notes ----------

const label = (path: string) => (isDrawing(path) ? `✎ ${nameOf(path).replace(/\.excalidraw$/i, "")}` : nameOf(path));
const inNotes = (path: string) => path.slice(NOTES_FOLDER.length + 1);
function notesHtml(): string {
  const all = [...freeNotes(), ...freeDrawings()];
  const q = query("notes");
  let html = "";
  if (form === "new") html += nameForm("Name, or folder/name", defaultFolder());
  if (problem) html += `<p class="warn">${esc(problem)}</p>`;
  if (q) {
    const hits = searchPages(all, q);
    return html + (hits.length ? `<ul>${hits.slice(0, MANY).map((h) => row(h.path, label(h.path), h.snippet || folderOf(inNotes(h.path)), h.path === page.path)).join("")}</ul>${more(hits.length)}` : `<p class="muted">No note has these words.</p>`);
  }
  if (!all.length) return `${html}<p class="muted">No notes yet. Press “+ Note”, or copy your Obsidian folders into <code>${NOTES_FOLDER}</code> in the app's folder. Notes about papers stay with their paper, in the library.</p>`;
  return html + tree(all, NOTES_FOLDER, (folder) => !!page.path?.startsWith(`${folder}/`), (p) => row(p, label(p), "", p === page.path));
}

/** New notes go where the open one is, else in this year's folder. */
const defaultFolder = () => (page.path ? inNotes(`${folderOf(page.path)}/`) : `${localDay().slice(0, 4)}/`);

const nameForm = (label: string, value: string) => `<form class="row"><input value="${esc(value)}" aria-label="${label}" placeholder="${label}" required /><button class="small">${form === "new" ? "Create" : "Rename"}</button></form>`;

/** Where the notes shown before were left, and whether they were being written. */
const left = new Map<string, { top: number; editing: boolean }>();

/** The last note left is saved: only then can it be read again in Dailies. */
let saved: Promise<void> = Promise.resolve();

function closePage(): Promise<void> {
  if (page.path) left.set(page.path, page.position());
  return (saved = page.close());
}

async function openDay(day: string): Promise<void> {
  await saved;
  if (app.openWriting === "dailies") await daily.open(day);
}

const dayOfPath = (path: string) => (freeNotes().includes(path) ? null : dayOf(nameOf(path)));

/** Give a daily a tab of its own, like a note, to have several open. */
async function openInTab(day: string): Promise<void> {
  const path = await dailyPath(day);
  await showNote(path);
}

/** Open a note in its tab. */
async function openPage(path: string, { write = false } = {}): Promise<void> {
  form = null;
  problem = "";
  const day = dayOfPath(path);
  const name = day ? shortDay(day, true) : nameOf(path);
  tabs.opened({ ...tabs.fileTab("note", path), title: name });
  // A daily isn't in the list of notes.
  alone(!!day);
  reading("notes", true);
  if (path === page.path) return render();
  void closePage();
  const was = left.get(path);
  const opened = page.openPath(path, day ? dayText(day) : name, write || was?.editing);
  render();
  await opened;
  if (page.path !== path) return;
  if (was) page.scrollTo(was.top);
  if (write) page.focus();
}

/** Show the note of a tab. */
async function showNote(path: string): Promise<void> {
  // It may be open in Dailies too.
  if (path === daily.path) await daily.flush();
  goTo("notes");
  await openPage(path);
}

/** Back to the list, without a note. */
function leaveNote(): void {
  if (!page.path) return;
  void closePage();
  alone(false);
  reading("notes", false);
  render();
}

/** What a typed name stands for, with its folders. */
function pathFor(typed: string): string {
  const parts = typed.split("/").map(cleanName).filter(Boolean);
  if (!parts.length || typed.trim().endsWith("/")) throw new Error("Give the note a name.");
  const path = `${NOTES_FOLDER}/${parts.join("/")}.md`;
  if (parts.length === 1 && lib().byCitekey(parts[0])) throw new Error("This is the citekey of a paper: its note is in the library.");
  return path;
}

async function onSubmit(f: HTMLFormElement): Promise<void> {
  problem = "";
  const was = form;
  try {
    const path = pathFor(f.querySelector("input")!.value);
    const same = freeNotes().find((p) => p.toLowerCase() === path.toLowerCase());
    if (was === "new") return await openPage(same ?? path, { write: !same });
    if (page.path && path !== page.path) {
      if (same && same !== page.path) throw new Error("Another note has this name.");
      await rename(page.path, path);
    }
    form = null;
  } catch (err) {
    problem = (err as Error).message;
  }
  render();
}

/** Move or rename a note. The links to it follow. */
async function rename(old: string, now: string): Promise<void> {
  const text = page.text;
  await page.flush();
  const item = await drive.getItemOrNull(old);
  if (!item) throw new Error("The note isn't saved yet. Write something first.");
  const linking = nameOf(old) === nameOf(now) ? [] : linkedFrom(old);
  const edits = linking.map((p) => ({ path: p, change: (t: string) => relink(t, p, old, now) }));
  // Worked out while the old name is still in the list.
  const changes: { path: string; text: string }[] = [];
  for (const e of edits) changes.push({ path: e.path, text: e.change((await loadNote({ citekey: nameOf(e.path), title: "", note_path: e.path, note_start: "" } as Article)).text) });
  await closePage();
  await drive.moveItem(item.id, folderOf(now), `${nameOf(now)}.md`);
  pageRemoved(old);
  pageSaved(now, text);
  tabs.moved(tabs.fileTab("note", old).id, tabs.fileTab("note", now));
  await openPage(now);
  let failed = 0;
  for (const c of changes) {
    try {
      const note = await loadNote({ citekey: nameOf(c.path), title: "", note_path: c.path, note_start: "" } as Article);
      await saveNote({ ...note, text: c.text });
      pageSaved(c.path, c.text);
    } catch {
      failed++;
    }
  }
  if (failed) problem = `${failed} note${failed === 1 ? " still links" : "s still link"} to the old name.`;
}

// ---------- Links ----------

function renderLinks(tab: Tab | null): void {
  if (!tab) return;
  const path = tab === "dailies" ? daily.path : page.path;
  const from = path ? linkedFrom(path) : [];
  const project = path && lib().projects().find((p) => path.toLowerCase().startsWith(`${projectFolder(p.name).toLowerCase()}/`))?.name;
  const section = $("writing").querySelector(`[data-tab="${tab}"] section`)!;
  if (tab === "notes") section.classList.toggle("empty", !path);
  if (tab === "notes" && form === "rename" && path) {
    // The new name may be being typed.
    if (!box(tab, ".writing-links form")) box(tab, ".writing-links").innerHTML = nameForm("New name", inNotes(path).replace(/\.md$/, ""));
  } else
    box(tab, ".writing-links").innerHTML = (project ? `<p class="muted">Project: <button class="link" data-project="${esc(project)}">${esc(project)}</button></p>` : "") + (from.length
      ? `<h3>Linked from</h3><ul>${from.map((p) => `<li><button class="link" data-path="${esc(p)}">${esc(title(p))}</button></li>`).join("")}</ul>`
      : "");
}

const title = (path: string) => {
  const day = dailies().get(dayOf(nameOf(path)) ?? "") === path && dayOf(nameOf(path));
  return day ? shortDay(day, true) : isPaperNote(path) ? (lib().byCitekey(nameOf(path))?.title ?? path) : nameOf(path);
};

/** Open the note a link points to; one that doesn't exist is started. */
function openLink(target: string, from: string): void {
  const path = resolve(target, from);
  const name = target.replace(/#.*$/, "").trim();
  const day = dayOf(nameOf(path ?? name));
  if (path && isPaperNote(path)) return openPaper(path);
  if (path && isDrawing(path)) return void openSketch(path);
  // From a paper's note or a map, the pop-up would stay over it.
  document.querySelectorAll<HTMLDialogElement>("dialog[open]").forEach((d) => d.querySelector<HTMLElement>("[data-close]")?.click());
  if (day) {
    goTo("dailies");
    reading("dailies", true);
    void openDay(day);
  } else {
    goTo("notes");
    try {
      // A new one goes next to the note it is linked from.
      const near = from.startsWith(`${NOTES_FOLDER}/`) && !isPaperNote(from) ? inNotes(`${folderOf(from)}/`) : `${localDay().slice(0, 4)}/`;
      void openPage(path ?? pathFor(name.includes("/") ? name : near + name), { write: !path });
    } catch (err) {
      tabs.toMain();
      problem = (err as Error).message;
      render();
    }
  }
}

async function openSketch(path: string): Promise<void> {
  await (await import("../drawing")).openDrawing(path);
  if (app.openWriting) render();
}

/** Open a file of the two tabs, where it belongs. */
export async function openFound(path: string): Promise<void> {
  if (isPaperNote(path)) return openPaper(path);
  if (isDrawing(path)) return openSketch(path);
  const day = [...dailies()].find(([, p]) => p === path)?.[0];
  goTo(day ? "dailies" : "notes");
  if (!day) return openPage(path);
  reading("dailies", true);
  await openDay(day);
}

/** Open the note of a day, ready to write. */
export async function openDaily(day: string): Promise<void> {
  goTo("dailies");
  reading("dailies", true);
  await openDay(day);
  daily.focus();
}

/** Start a note, or open the one that has this path. */
export async function openNew(path: string): Promise<void> {
  const same = freeNotes().find((p) => p.toLowerCase() === path.toLowerCase());
  goTo("notes");
  await openPage(same ?? path, { write: !same });
}

function openPaper(path: string): void {
  void import("../notepopup").then((p) => p.openCited(nameOf(path)));
}

function goTo(tab: Tab): void {
  if (tab === "dailies") {
    if (app.openWriting === tab && !tabs.activeTab()) return;
    tabs.toMain();
  } else tabs.keepMain();
  if (app.openWriting === tab) return;
  app.showTopic(null);
  showWriting(tab);
}

async function openFile(target: string, from: string): Promise<void> {
  // Opened now: later, the browser would take it for an unwanted window.
  const pdf = /\.pdf$/i.test(target);
  const tab = pdf ? window.open("", "_blank") : null;
  try {
    const url = await fileUrl(target, from);
    if (tab) tab.location.href = url;
    else {
      // Not shown here: a page in it could act as this app.
      const a = document.createElement("a");
      a.href = url;
      a.download = target.slice(target.lastIndexOf("/") + 1);
      a.click();
    }
  } catch (err) {
    tab?.close();
    alert(`Could not open ${target}: ${(err as Error).message}`);
  }
}

// ---------- Clicks ----------

async function onClick(e: Event): Promise<void> {
  const el = (e.target as HTMLElement).closest<HTMLElement>("[data-day], [data-month], [data-today], [data-calendar], [data-older], [data-own-tab], [data-path], [data-new], [data-new-drawing], [data-rename], [data-delete], [data-back], [data-project]");
  if (!el || !app.openWriting) return;
  const d = el.dataset;
  if (d.project) return app.showProject(d.project);
  if (d.back !== undefined) return void reading(app.openWriting, false);
  if (d.today !== undefined || d.day) {
    return openDaily(d.day ?? localDay());
  }
  if (d.calendar !== undefined) {
    calendar = !calendar;
    localStorage.setItem(CALENDAR_KEY, calendar ? "1" : "0");
    el.setAttribute("aria-pressed", String(calendar));
    if (calendar) month = (daily.day ?? localDay()).slice(0, 7);
    renderList();
    return void (calendar && (box("dailies", ".writing-list").scrollTop = 0));
  }
  if (d.older !== undefined) {
    listed += MANY;
    return renderList();
  }
  if (d.ownTab !== undefined) return void (daily.day && openInTab(daily.day));
  if (d.month) {
    const [y, m] = month.split("-").map(Number);
    month = new Date(Date.UTC(y, m - 1 + Number(d.month), 1)).toISOString().slice(0, 7);
    return renderList();
  }
  if (d.path) {
    const { metaKey, ctrlKey } = e as MouseEvent;
    const day = dayOfPath(d.path);
    if (day && (metaKey || ctrlKey)) return openInTab(day);
    return openFound(d.path);
  }
  if (d.newDrawing !== undefined) {
    const { newDrawingPath } = await import("../drawing");
    // In the folder itself: this one belongs to no note.
    return openSketch(`${NOTES_FOLDER}/${defaultFolder()}${nameOf(newDrawingPath(""))}.md`);
  }
  if (d.new !== undefined || d.rename !== undefined) {
    const kind = d.new !== undefined ? "new" : "rename";
    form = form === kind ? null : kind;
    problem = "";
    render();
    const input = $("writing").querySelector<HTMLInputElement>('[data-tab="notes"] form input');
    input?.focus();
    input?.setSelectionRange(input.value.length, input.value.length);
    return;
  }
  if (d.delete !== undefined && page.path) {
    const { path } = page;
    if (!confirm(`Delete the note “${nameOf(path)}”? ${drive.hasRecycleBin() ? "You can get it back from the OneDrive recycle bin." : "This can't be undone."}`)) return;
    try {
      await page.flush();
      await page.close();
      await removeNote(path);
      pageRemoved(path);
      left.delete(path);
      await tabs.close(tabs.fileTab("note", path).id);
    } catch (err) {
      problem = `The note was not deleted: ${(err as Error).message}`;
    }
    render();
  }
}
