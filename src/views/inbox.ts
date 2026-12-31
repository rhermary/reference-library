// "PDFs to add": PDFs dropped on the app wait in PDFs/_Scratch while their paper is
// looked up. Each one is then added as a new paper, or attached to the paper it
// belongs to when that is already in the library. Nothing is added without a click.
// The panel shows the PDFs directly in _Scratch, or those of one topic (views/topics.ts).

import { isMarkup } from "../annotations";
import { $, app, closePanel, commit, esc, lib, online, openPanel, readFile, showPanel, today } from "../app";
import { get, set } from "../cache";
import { makeCitekey, uniqueCitekey } from "../citekey";
import { normTitle, type Article, type Highlight } from "../db";
import * as drive from "../drive";
import { articleKey, findInLibrary, findOnline, readPageOne, type Match, type PageOne } from "../identify";
import { queryFromFileName, type Candidate } from "../lookup";
import { mainKind } from "../pdf";
import { shortVenue } from "../venues";
import * as scratch from "../scratch";
import { asScratchPaper, dropNotes, findNotes, followPdf, giveNotes, hasNotes, rekeyHighlights, scratchNotePath } from "../scratchnotes";
import { asPaper } from "../reviewfiles";
import * as tabs from "../tabs";
import { openAdd } from "./add";
import { filters } from "./sidebar";
import { questionOf, receiveLists } from "./suggestions";

export interface Item {
  file: scratch.ScratchFile;
  /** The folder of _Scratch it is in, "" for none. */
  topic: string;
  /** waiting: not looked at yet; error: could not be read or stored. */
  state: "waiting" | "working" | "ready" | "error";
  message: string;
  page: PageOne | null;
  /** null until looked up online. */
  candidates: Candidate[] | null;
  /** The paper it is, when it isn't in the library: found for sure, or picked by hand. */
  chosen: Candidate | null;
  match: Match | null;
  /** Papers the user said are not this one. */
  rejected: Set<string>;
  /** The PDF the matched paper already has. */
  current: (drive.DriveItem & { path: string }) | null;
  identical: boolean;
  picking: boolean;
}

/** What was found in a file is kept on this device, so it is only read and looked up once. */
interface Remembered {
  modified: string;
  page: PageOne;
  candidates: Candidate[] | null;
  chosen: Candidate | null;
}
const CACHE_KEY = "scratch:found";

let items: Item[] = [];
let topics: string[] = [];
/** What the panel shows: the PDFs of a topic ("" for those in none), or only one of them. */
let scope = "";
let only: Item | null = null;
const shown = (i: Item) => (only ? i === only : i.topic === scope);

/** For the topic page and the sidebar. */
export const inboxHooks = { changed: () => {} };
export const itemsOf = (topic: string) => items.filter((i) => i.topic === topic);
/** How many PDFs wait to be dealt with. Those in a topic are kept, not waiting. */
export const waiting = () => itemsOf("").filter((i) => i.file.path).length;
export const allTopics = () => topics;
/** What the last action did. */
export let lastDone = "";
/** Files dealt with since the app opened: a listing asked for just before may still have them. */
const gone = new Set<string>();
let running = false;
let uploading = 0;
let searchTimer: number | undefined;

const dialog = () => $("inbox").closest("dialog")!;
const errorText = (err: unknown) => (err as Error).message;

/** Whether PDFs are still being stored: closing the page now would lose them. */
export const isUploading = () => uploading > 0;

function newItem(file: scratch.ScratchFile, topic = scratch.topicOf(file.path)): Item {
  return {
    file, topic, state: "waiting", message: "", page: null, candidates: null, chosen: null,
    match: null, rejected: new Set(), current: null, identical: false, picking: false,
  };
}

// ---------- Getting PDFs in ----------

/** Store dropped or chosen PDFs in _Scratch, or in one of its topics, and show them. Lists of suggestions go to theirs. */
export async function receive(files: File[], topic = ""): Promise<void> {
  if (!online()) {
    alert("PDFs can't be added when only a database file is open.");
    return;
  }
  const lists = files.filter((f) => /\.json$/i.test(f.name));
  if (lists.length) {
    await receiveLists(lists);
    if (lists.length === files.length) return;
  }
  const pdfs = files.filter((f) => /\.pdf$/i.test(f.name) || f.type === "application/pdf");
  if (!pdfs.length) {
    alert("Only PDF files can be added.");
    return;
  }
  if (topic) {
    // The topic's page lists them, unless its PDFs are being gone through already.
    if (!dialog().open) app.showTopic(topic);
  } else if (!dialog().open) {
    scope = "";
    only = null;
    renderPanel();
    // Over the other panels, so a form being filled in is still there after.
    openPanel("inbox");
    renderAll();
  }
  uploading += pdfs.length;
  // The files already waiting must be known first, or one dropped twice would show twice.
  await refreshInbox();
  for (const f of pdfs) {
    const item = newItem({ id: "", name: f.name, path: "", webUrl: "", lastModified: "" }, topic);
    item.state = "working";
    item.message = `Saving in ${scratch.scratchFolder()}${topic ? `/${topic}` : ""}…`;
    items.unshift(item);
    renderAll();
    try {
      const bytes = await readFile(f);
      // Some sites answer with a web page instead of the PDF.
      if (!new TextDecoder("latin1").decode(bytes.subarray(0, 1024)).includes("%PDF")) throw new Error("this is not a PDF");
      item.file = await scratch.addToScratch(f.name, bytes, topic);
      items = items.filter((i) => i === item || i.file.path !== item.file.path);
      gone.delete(item.file.path);
      renderAll();
      item.state = "waiting";
      await identify(item, bytes);
    } catch (err) {
      item.state = "error";
      item.message = `Not saved: ${errorText(err)}`;
    }
    uploading--;
    renderAll();
  }
  void run();
}

/** Read what is in _Scratch, keeping what is already known about each file. */
export async function refreshInbox(): Promise<void> {
  if (!online()) return;
  // PDFs stored or moved while the list is being read may be missing from it.
  const before = new Set(items.map((i) => i.file.path));
  let files: scratch.ScratchFile[];
  let folders: string[];
  try {
    [files, folders] = await Promise.all([scratch.listScratch(), scratch.listTopics()]);
  } catch {
    return; // keep the list we have
  }
  topics = folders.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
  const known = new Map(items.map((i) => [i.file.path, i]));
  const listed = new Set(files.map((f) => f.path));
  const unsaved = items.filter((i) => !i.file.path || (!before.has(i.file.path) && !listed.has(i.file.path)));
  items = [...unsaved, ...files.filter((f) => !gone.has(f.path)).sort((a, b) => b.lastModified.localeCompare(a.lastModified)).map((f) => {
    const old = known.get(f.path);
    return old && (old.file.lastModified === f.lastModified || old.state === "working") ? old : newItem(f);
  })];
  renderAll();
  tabs.pruneScratch(items.map((i) => i.file));
  void findNotes(items.filter((i) => i.file.path).map((i) => i.file)).catch(() => undefined);
}

/** What was found before, unless the file was replaced since. */
async function remembered(item: Item): Promise<Remembered | undefined> {
  const all = (await get<Record<string, Remembered>>(CACHE_KEY)) ?? {};
  const r = all[item.file.path];
  return r?.modified === item.file.lastModified ? r : undefined;
}

async function remember(item: Item): Promise<void> {
  if (!item.page) return;
  const all = (await get<Record<string, Remembered>>(CACHE_KEY)) ?? {};
  const here = new Set(items.map((i) => i.file.path));
  for (const path of Object.keys(all)) if (!here.has(path)) delete all[path];
  // An empty answer may only mean no internet: look again next time.
  const candidates = item.candidates?.length ? item.candidates : null;
  all[item.file.path] = { modified: item.file.lastModified, page: item.page, candidates, chosen: item.chosen };
  await set(CACHE_KEY, all);
}

// ---------- Finding the papers ----------

/** Go through the waiting files one by one, while the panel is open. */
async function run(): Promise<void> {
  if (running) return;
  running = true;
  try {
    for (let item; dialog().open && (item = items.find((i) => shown(i) && i.state === "waiting" && i.file.path)); ) await identify(item);
  } finally {
    running = false;
  }
}

/** Show what is already known about the PDFs of a topic, without downloading any. */
export async function recall(topic: string): Promise<void> {
  for (const item of itemsOf(topic)) {
    if (item.state !== "waiting" || item.page) continue;
    const known = await remembered(item);
    if (!known || item.state !== "waiting") continue;
    item.page = known.page;
    item.candidates = known.candidates;
    item.chosen = known.chosen;
    item.match = findInLibrary(known.page, item.file.name, known.chosen, item.rejected);
    renderCounts();
    // Searching the library takes a moment for each: let the page react in between.
    await new Promise((done) => setTimeout(done));
  }
}

async function identify(item: Item, bytes?: Uint8Array): Promise<void> {
  item.state = "working";
  try {
    const known = await remembered(item);
    if (known) {
      item.page = known.page;
      item.candidates = known.candidates;
      item.chosen = known.chosen;
    } else {
      step(item, "Reading the first page…");
      item.page = await readPageOne(bytes ?? (await drive.downloadById(item.file.id)));
    }
    await settle(item);
    await remember(item);
  } catch (err) {
    item.state = "error";
    item.message = errorText(err);
  }
  render(item);
}

function step(item: Item, message: string) {
  item.state = "working";
  item.message = message;
  render(item);
}

/** Decide what the file is: a paper in the library, a new one, or a question for the user. */
async function settle(item: Item): Promise<void> {
  const page = item.page!;
  const search = () => findInLibrary(page, item.file.name, item.chosen, item.rejected);
  item.match = search();
  if (!item.match?.sure && !item.candidates && !item.chosen && isConfidential(page)) item.candidates = [];
  if (!item.match?.sure && !item.candidates && !item.chosen) {
    step(item, "Looking for the paper online…");
    const found = await findOnline(page, item.file.name);
    item.candidates = found.candidates;
    if (found.sure) item.chosen = found.candidates[0];
    item.match = search();
  }
  item.current = null;
  item.identical = false;
  if (item.match) {
    step(item, "Checking the paper's PDF…");
    item.current = await scratch.currentPdf(item.match.article);
    if (item.current) item.identical = await scratch.sameFile(item.file.path, item.current);
  }
  item.state = "ready";
  item.message = "";
}

/** The library changed: another waiting file may be the same paper. */
async function resettle(title: string): Promise<void> {
  const norm = normTitle(title);
  for (const i of [...items]) {
    if (i.state !== "ready" || !i.page) continue;
    const titles = [i.page.title, i.chosen?.title, i.match?.article.title].map((t) => normTitle(t ?? ""));
    if (titles.includes(norm) || (norm && i.page.head.includes(norm))) await identify(i);
  }
}

// ---------- Reading them ----------

export const titleOf = (i: Item) =>
  (i.match?.sure && i.match.article.title) || i.chosen?.title || i.page?.title || i.file.name.replace(/\.pdf$/i, "");

export const paperOf = (i: Item): Article => asScratchPaper(i.file, titleOf(i));

/** Open a PDF in a tab, with its note. */
export async function openItem(item: Item, at?: Highlight): Promise<void> {
  const a = paperOf(item);
  await rekeyHighlights(a.citekey, a);
  await (await import("../reader")).openPaper(a, { at });
}

/** Open the PDF this note is about. False if there is none. */
export function openNoteOf(path: string): boolean {
  const item = items.find((i) => i.file.path && scratchNotePath(i.file.path) === path);
  if (item) void openItem(item);
  return !!item;
}

/** Add the PDF that is in the reader. */
export async function addShown(a: Article): Promise<void> {
  const find = () => items.find((i) => i.file.path === a.pdf_path);
  if (!find()) await refreshInbox();
  const item = find();
  if (item) await openInbox(item.topic, item);
  else alert("This PDF isn't in Scratch any more.");
}

/** Leave the PDF if it is on screen: its file is about to move. True if it was. */
function putAway(item: Item): boolean {
  const on = tabs.activeTab()?.id === tabs.paperTab(paperOf(item)).id;
  if (on) tabs.toUnder();
  return on;
}

/** The papers PDFs of Scratch became, by the id of their tab. */
const became = new Map<string, Article>();

/** The PDF is this paper's now: its note, highlights and tab too. Returns what to tell if the note couldn't be moved. */
async function handOver(item: Item, a: Article): Promise<string> {
  const { id } = tabs.paperTab(paperOf(item));
  let problem = "";
  try {
    await giveNotes(item.file, a);
  } catch (err) {
    problem = ` Its note is still in ${scratchNotePath(item.file.path)}: ${errorText(err)}.`;
  }
  app.closePaper(id);
  const now = lib().get(a.citekey, a.title) ?? a;
  tabs.replaced(id, tabs.paperTab(now));
  became.set(id, now);
  return problem;
}

// ---------- Actions ----------

/** A paper sent to a reviewer says so on every page (CVPR, ICCV, ECCV…). Its title must not be sent to a search engine. */
const isConfidential = (page: PageOne | null) => !!page?.text.includes("confidentialreviewcopy");

/** Move a waiting PDF to the papers to review. */
async function toReviews(item: Item): Promise<void> {
  const { name, id } = item.file;
  const bytes = await drive.downloadById(id);
  closePanel("inbox");
  await app.addReviews([new File([bytes as Uint8Array<ArrayBuffer>], name, { type: "application/pdf" })], async () => {
    putAway(item);
    // The paper just added.
    const review = [...lib().reviews()].sort((a, b) => b.added.localeCompare(a.added))[0];
    if (review && hasNotes(item.file)) await handOver(item, asPaper(review));
    await drive.removeItem(id);
    gone.add(item.file.path);
    items = items.filter((i) => i !== item);
    renderAll();
  });
}

const isNew = (i: Item) => i.state === "ready" && !i.match && !!i.chosen;
const isMissingPdf = (i: Item) => i.state === "ready" && !!i.match?.sure && !i.current;
const isEasy = (i: Item) => !i.picking && (isNew(i) || isMissingPdf(i));

/** Run an action on an item that takes it out of the list. */
async function finish(item: Item, message: string, title: string | null, action: () => Promise<string>): Promise<void> {
  step(item, message);
  const reading = putAway(item);
  try {
    const done = await action();
    gone.add(item.file.path);
    items = items.filter((i) => i !== item);
    lastDone = done;
    const msg = document.getElementById("inbox-msg");
    if (msg) msg.textContent = done;
    // Opened for this PDF only: back to the topic.
    if (only === item) closePanel("inbox");
    app.refresh();
    app.redrawMap();
    // It was being read: go on in the paper's tab.
    const { id } = tabs.paperTab(paperOf(item));
    const next = became.get(id);
    if (reading && next) void import("../reader").then((r) => r.openPaper(next));
  } catch (err) {
    // Look again: the paper may have been added, or have a PDF now.
    await settle(item).catch(() => undefined);
    item.state = "ready";
    item.message = `That didn't work: ${errorText(err)}`;
  }
  renderAll();
  if (title) await resettle(title);
}

/** Keep the paper listed under the topic its PDF was in. */
async function keepTopic(item: Item, a: Article): Promise<void> {
  const box = document.getElementById("inbox-tag") as HTMLInputElement | null;
  if (item.topic && box?.checked !== false) await scratch.tagWithTopic(a, item.topic);
}

const attach = (item: Item, a: Article) =>
  finish(item, "Moving the PDF…", a.title, async () => {
    await scratch.fileAs(item.file, a, item.page!.source);
    await keepTopic(item, a);
    return `Attached the PDF to ${a.citekey}.${await handOver(item, a)}`;
  });

function addNew(item: Item): Promise<void> {
  const c = item.chosen!;
  const citekey = uniqueCitekey(makeCitekey(c.authors[0], c.year, c.title), (k) => lib().hasCitekey(k));
  const read = Number(($("inbox-status") as HTMLSelectElement).value);
  const project = ($("inbox-project") as HTMLSelectElement).value;
  return finish(item, "Adding…", c.title, async () => {
    const article = { citekey, title: c.title, authors: c.authors, venue: c.venue, year: c.year, link: c.link, pdf_link: c.pdfLink, tags: [], read };
    await commit({ kind: "add", article, date: today() });
    if (project) await commit({ kind: "assign", citekey, title: c.title, project, on: true });
    const added = lib().get(citekey, c.title)!;
    await scratch.fileAs(item.file, added, item.page!.source);
    await keepTopic(item, added);
    return `Added ${citekey}.${await handOver(item, added)}`;
  });
}

const easy = (item: Item) => (item.match ? attach(item, item.match.article) : addNew(item));

/** Add everything that needs no decision. Items are checked again after each one, so two copies of a paper are not both added. */
async function addAll(): Promise<void> {
  const list = items.filter((i) => shown(i) && isEasy(i));
  for (const item of list) if (items.includes(item) && isEasy(item)) await easy(item);
}

function edit(item: Item, candidate: Candidate | null): void {
  openAdd(candidate ? "" : item.page?.title || queryFromFileName(item.file.name), (a) => void pick(item, a), {
    candidate: candidate ?? undefined,
    pdfName: item.file.name,
  });
}

/** The user says which paper of the library it is. */
async function pick(item: Item, a: Article): Promise<void> {
  item.picking = false;
  item.rejected.delete(articleKey(a));
  step(item, "Checking the paper's PDF…");
  try {
    item.match = { article: a, sure: true, others: [] };
    item.current = await scratch.currentPdf(a);
    item.identical = !!item.current && (await scratch.sameFile(item.file.path, item.current));
    item.state = "ready";
    item.message = "";
  } catch (err) {
    item.state = "error";
    item.message = errorText(err);
  }
  // It was chosen by hand: only stop when the paper has a PDF already.
  if (isMissingPdf(item)) await attach(item, a);
  else renderAll();
}

export async function remove(item: Item): Promise<void> {
  const where = drive.hasRecycleBin() ? "It goes to the OneDrive recycle bin." : "It is deleted from this computer.";
  // Nothing is lost when the library has the very same file.
  if (!item.identical && !confirm(`Delete ${item.file.name}${hasNotes(item.file) ? " with its note and highlights" : ""}? ${where}`)) return;
  await finish(item, "Deleting…", null, async () => {
    await drive.removeItem(item.file.id);
    const a = item.identical && item.match?.article;
    if (a) await keepTopic(item, a);
    let more = "";
    if (a) more = await handOver(item, a);
    else await dropNotes(item.file).catch(() => undefined);
    // The database may not have known about the PDF that is there.
    if (a && item.current && a.pdf_path !== item.current.path)
      await commit({ kind: "pdf", citekey: a.citekey, title: a.title, path: item.current.path, date: today() });
    return `Deleted ${item.file.name}.${more}`;
  });
}

/** Take a PDF that could not be stored off the list. */
export function dismiss(item: Item): void {
  items = items.filter((i) => i !== item);
  renderAll();
}

async function preview(item: Item): Promise<void> {
  const viewer = await import("../viewer");
  const again = only;
  const topic = scope;
  showPanel(null);
  await viewer.previewPdf(item.file.path, item.file.name, () => void openInbox(topic, again));
}

/** Put a waiting PDF in another topic, or in none (""). */
export async function moveTo(item: Item, topic: string): Promise<void> {
  if (topic === item.topic || item.state === "working") return;
  const before = item.state;
  step(item, "Moving…");
  try {
    putAway(item);
    const old = item.file;
    const from = old.path;
    const tab = tabs.paperTab(paperOf(item)).id;
    item.file = await scratch.moveToTopic(old, topic);
    item.topic = topic;
    gone.add(from);
    gone.delete(item.file.path);
    item.state = before;
    item.message = "";
    lastDone = `Moved ${item.file.name} to ${topic || scratch.scratchFolder()}.`;
    tabs.replaced(tab, tabs.paperTab(paperOf(item)));
    await followPdf(old, item.file).catch((err) => (lastDone += ` Its note is still in ${scratchNotePath(from)}: ${errorText(err)}.`));
    await remember(item);
  } catch (err) {
    item.state = before;
    item.message = `Not moved: ${errorText(err)}`;
  }
  renderAll();
}

/** Create a topic. Returns its name as a folder. */
export async function addTopic(name: string): Promise<string> {
  const typed = await scratch.createTopic(name);
  await refreshInbox();
  const topic = topics.find((t) => t.toLowerCase() === typed.toLowerCase());
  if (!topic) topics.push(typed);
  return topic ?? typed;
}

/** Choices for moving a PDF. */
export const topicSelect = (item: Item) =>
  `<select class="small move" data-move aria-label="Move to a topic"><option value="${esc(item.topic)}" selected>Move to…</option>${["", ...topics]
    .filter((t) => t !== item.topic)
    .map((t) => `<option value="${esc(t)}">${t ? esc(t) : "No topic"}</option>`)
    .join("")}</select>`;

async function onClick(e: Event): Promise<void> {
  const b = (e.target as HTMLElement).closest<HTMLElement>("[data-act]");
  const li = b?.closest<HTMLElement>("li[data-item]");
  const item = li && items[Number(li.dataset.item)];
  if (!b || !item) return;
  const a = item.match?.article;
  switch (b.dataset.act) {
    case "add": return addNew(item);
    case "attach": return attach(item, a!);
    case "both":
      return finish(item, "Moving the PDF…", a!.title, async () => {
        await scratch.keepBoth(item.file, a!, item.current!, item.page!.source);
        await keepTopic(item, a!);
        return `Kept both PDFs of ${a!.citekey}.${await handOver(item, a!)}`;
      });
    case "replace":
      return finish(item, "Moving the PDFs…", a!.title, async () => {
        await scratch.replaceCurrent(item.file, a!, item.current!, item.page!.source);
        await keepTopic(item, a!);
        return `${a!.citekey} now uses the new PDF. The previous one is kept next to it.${await handOver(item, a!)}`;
      });
    case "remove": return remove(item);
    case "dismiss": return dismiss(item);
    case "review": return toReviews(item);
    case "preview": return preview(item);
    case "edit": return edit(item, item.chosen);
    case "manual": return edit(item, null);
    case "same":
      item.match!.sure = true;
      return render(item);
    case "different":
      for (const x of [a!, ...item.match!.others]) item.rejected.add(articleKey(x));
      return identify(item);
    case "version": return pick(item, item.match!.others[Number(b.dataset.i)]);
    case "pick":
      item.picking = !item.picking;
      return render(item);
    case "candidate":
      item.chosen = item.candidates![Number(b.dataset.i)];
      item.picking = false;
      return reconsider(item);
    case "article": {
      const found = lib().get(b.dataset.key!, b.dataset.title!);
      return found && pick(item, found);
    }
    case "retry":
      item.candidates = null;
      item.chosen = null;
      return reconsider(item);
  }
}

/** Settle again after the user changed something, and remember it. */
async function reconsider(item: Item): Promise<void> {
  try {
    await settle(item);
    await remember(item);
  } catch (err) {
    item.state = "error";
    item.message = errorText(err);
  }
  render(item);
}

// ---------- Display ----------

export const paperMeta = (p: { authors: string[] | string | null; venue: string | null; year: number | null }, citekey = "") => {
  const authors = Array.isArray(p.authors) ? p.authors : (p.authors ?? "").split(/,\s*/);
  return `<span class="meta">${esc(authors.slice(0, 3).join(", "))}${authors.length > 3 ? " et al." : ""} · ${esc(shortVenue(p.venue))} ${p.year ?? ""}${
    citekey ? ` · <code>${esc(citekey)}</code>` : ""
  }</span>`;
};
const paper = (p: { title: string } & Parameters<typeof paperMeta>[0], citekey = "") =>
  `<div class="paper-found"><span class="title">${esc(p.title)}</span>${paperMeta(p, citekey)}</div>`;
const button = (act: string, label: string, main = false, extra = "") =>
  `<button type="button" class="small ${main ? "" : "ghost"}" data-act="${act}" ${extra}>${label}</button>`;
const row = (...buttons: string[]) => `<div class="row wrap">${buttons.join("")}</div>`;

function pickerHtml(item: Item): string {
  return `
    ${
      item.candidates?.length
        ? `<ul class="hits">${item.candidates
            .map((c, i) => `<li><button type="button" class="hit" data-act="candidate" data-i="${i}"><span class="title">${esc(c.title)}</span>${paperMeta(c)}</button></li>`)
            .join("")}</ul>`
        : ""
    }
    <input data-search placeholder="Search your library for this paper…" aria-label="Search your library" />
    <ul class="hits" data-hits></ul>
    ${row(button("manual", "Search online or enter by hand"), button("retry", "Look again"))}`;
}

function bodyHtml(item: Item): string {
  if (item.state === "working" || item.state === "waiting") return `<p class="muted">${esc(item.message || "Waiting…")}</p>`;
  if (item.state === "error") return `<p class="warn">${esc(item.message)}</p>${item.file.path ? row(button("retry", "Try again"), button("remove", "Delete")) : row(button("dismiss", "OK"))}`;
  const problem = item.message ? `<p class="warn">${esc(item.message)}</p>` : "";
  if (item.picking) return `${problem}<p>Which paper is it?</p>${pickerHtml(item)}${row(button("pick", "Back"))}`;

  const m = item.match;
  if (m) {
    const a = m.article;
    const known = paper(a, a.citekey);
    if (!m.sure)
      return `${problem}<p class="verdict ask">This may be a paper you already have:</p>${known}${row(
        button("same", "Yes, it's this one", true),
        button("different", "No, another paper"),
      )}`;
    const others = m.others.length
      ? `<p class="muted">Also in the library: ${m.others
          .map((o, i) => `${esc(shortVenue(o.venue))} ${o.year ?? ""} ${button("version", `Use ${esc(o.citekey)}`, false, `data-i="${i}"`)}`)
          .join(" ")}</p>`
      : "";
    if (!item.current)
      return `${problem}<p class="verdict">Already in your library, without a PDF:</p>${known}${others}${row(
        button("attach", "Attach this PDF", true),
        button("different", "Not this paper"),
        button("remove", "Delete"),
      )}`;
    if (item.identical)
      return `${problem}<p class="verdict ask">You already have this exact PDF:</p>${known}${others}${row(
        button("remove", "Delete this copy", true),
        button("different", "Not this paper"),
      )}`;
    const marks = lib().paperHighlights(a.citekey, a.title).filter(isMarkup).length;
    // The official PDF opens first. When that says nothing, the user chooses.
    const official = [mainKind(a), item.page!.source.kind].map((k) => k === "official");
    const choices =
      official[0] !== official[1]
        ? [button(official[0] ? "both" : "replace", "Keep both, open the official one", true)]
        : [button("both", "Keep both, open the current one", true), button("replace", "Keep both, open the new one")];
    return `${problem}<p class="verdict ask">Already in your library, with another PDF${
      a.pdf_source && a.pdf_source !== "tocheck" && a.pdf_source !== "unknown" ? ` (${esc(a.pdf_source)})` : ""
    }:</p>${known}${others}
      <p class="muted">The new file ${item.page!.source.detail && item.page!.source.kind !== "unknown" ? `looks like: ${esc(item.page!.source.detail)}` : "has no mark saying where it is from"}.${
        marks ? ` If the new one opens first, your ${marks} highlight${marks === 1 ? " is" : "s are"} copied to the same passage${marks === 1 ? "" : "s"} there.` : ""
      }</p>${row(
        ...choices,
        button("remove", "Delete the new one"),
        button("different", "Not this paper"),
      )}`;
  }
  if (item.chosen)
    return `${problem}<p class="verdict new">New paper:</p>${paper(item.chosen)}${row(
      button("add", "Add", true),
      button("edit", "Edit details"),
      button("pick", "Not this paper"),
      button("remove", "Delete"),
    )}`;
  if (isConfidential(item.page) && !item.candidates?.length)
    return `${problem}<p class="verdict ask">This is a confidential review copy, so it wasn't looked up online.</p>${row(
      button("review", "Add to papers to review", true),
      button("pick", "It's a paper for my library"),
      button("remove", "Delete"),
    )}`;
  return `${problem}<p class="verdict ask">${item.candidates?.length ? "Not sure which paper this is. Is it one of these?" : "The paper was not found."}</p>${pickerHtml(item)}${row(
    button("remove", "Delete"),
  )}`;
}

function itemHtml(item: Item): string {
  return `<div class="file-name"><code>${esc(item.file.name)}</code>${item.file.path ? `<button type="button" class="link" data-act="preview">Open</button>${topics.length && item.state !== "working" ? topicSelect(item) : ""}` : ""}</div>${bodyHtml(item)}`;
}

/** Draw one item again, so a search being typed in another one is kept. */
function render(item: Item): void {
  const li = $("inbox").querySelector<HTMLElement>(`li[data-item="${items.indexOf(item)}"]`);
  if (li) li.innerHTML = itemHtml(item);
  renderCounts();
}

function renderCounts(): void {
  inboxHooks.changed();
  const all = document.getElementById("inbox-all") as HTMLButtonElement | null;
  if (!all) return;
  const ready = items.filter((i) => shown(i) && isEasy(i)).length;
  all.hidden = ready < 2;
  all.textContent = `Add all ${ready} that were found`;
}

function renderAll(): void {
  const list = document.getElementById("inbox-list");
  if (list) {
    list.innerHTML = items.map((i, n) => (shown(i) ? `<li data-item="${n}">${itemHtml(i)}</li>` : "")).join("");
    $("inbox-empty").hidden = items.some(shown);
  }
  renderCounts();
}

/** Build the panel once per opening, so the status and project chosen for new papers are kept while working. */
function renderPanel(): void {
  $("inbox").innerHTML = `
    <h2>${scope ? `PDFs in “${esc(scope)}”` : "PDFs to add"}</h2>
    <p class="muted">${
      scope
        ? `Add the ones you want in your library. The others stay in <code>${esc(scratch.scratchFolder())}/${esc(scope)}</code>.`
        : `Drop PDFs anywhere in the app. They wait in <code>${esc(scratch.scratchFolder())}</code> until you add them, so you can also close this and do it later.`
    }</p>
    <div class="row wrap inbox-tools">
      <label class="small button ghost">Choose PDFs<input id="inbox-files" type="file" accept="application/pdf,.pdf" multiple hidden /></label>
      <label>New papers are <select id="inbox-status">${lib()
        .statuses()
        .map((s) => `<option value="${s.read}" ${s.read === -1 ? "selected" : ""}>${esc(s.meaning)}</option>`)
        .join("")}</select></label>
      <label>in <select id="inbox-project"><option value="">no project</option>${lib()
        .projects()
        .map((p) => `<option ${p.name === filters.project ? "selected" : ""}>${esc(p.name)}</option>`)
        .join("")}</select></label>
      ${scope ? `<label class="check"><input id="inbox-tag" type="checkbox" checked /> Tag them “${esc(scratch.topicTag(scope))}”, so they stay listed in the topic</label>` : ""}
    </div>
    <button type="button" id="inbox-all" hidden></button>
    <p id="inbox-msg" class="muted" role="status"></p>
    <p id="inbox-empty" class="muted" hidden>Nothing is waiting.</p>
    <ul id="inbox-list"></ul>
    <button type="button" class="ghost" id="inbox-close">Close</button>`;
  $("inbox-close").onclick = () => closePanel("inbox");
  $("inbox-all").onclick = () => void addAll();
  $("inbox-files").onchange = (e) => {
    const input = e.target as HTMLInputElement;
    const files = [...(input.files ?? [])];
    input.value = "";
    if (files.length) void receive(files, scope);
  };
}

/** Go through the PDFs of a topic ("" for those in none), or only one of them. */
export async function openInbox(topic = "", item: Item | null = null): Promise<void> {
  scope = topic;
  only = item;
  renderPanel();
  showPanel("inbox");
  renderAll();
  await refreshInbox();
  await run();
}

function onSearch(input: HTMLInputElement): void {
  window.clearTimeout(searchTimer);
  searchTimer = window.setTimeout(() => {
    const list = input.parentElement!.querySelector<HTMLElement>("[data-hits]")!;
    const text = input.value.trim();
    const hits = text.length < 3 ? [] : lib().search({ text, limit: 6 });
    list.innerHTML = hits
      .map(
        (a) => `<li><button type="button" class="hit" data-act="article" data-key="${esc(a.citekey)}" data-title="${esc(a.title)}">
          <span class="title">${esc(a.title)}</span>${paperMeta(a, a.citekey)}</button></li>`,
      )
      .join("");
  }, 250);
}

// ---------- Drag and drop, anywhere in the app ----------

const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files");
/** A file field takes dropped files itself. */
const isFileField = (e: DragEvent) => e.target instanceof HTMLInputElement && e.target.type === "file";

/** Over the text of a note: the file goes with that note. */
const intoNote = (e: DragEvent) => !!(e.target as Element | null)?.closest?.("[data-takes-files]");

/** Where a dropped PDF goes: the topic under the pointer, else the one being shown. */
function topicAt(e: DragEvent): string {
  if (dialog().open) return scope;
  const over = (e.target as Element | null)?.closest?.<HTMLElement>("[data-topic]");
  if (over) return over.dataset.topic!;
  return app.openMapPath === null && $("viewer").hidden && questionOf(app.openTopic) === null ? app.openTopic ?? "" : "";
}

/** Whether a dropped PDF is a paper to review: on their page, their form, or their name in the sidebar. */
function forReviews(e: DragEvent): boolean {
  if (dialog().open) return false;
  if ($("review").closest("dialog")!.open) return true;
  if ((e.target as Element | null)?.closest?.("[data-topic]")) return false;
  return Boolean((e.target as Element | null)?.closest?.("[data-reviews]")) || (app.openReviews && app.openMapPath === null && !!$("viewer").hidden);
}

function showHint(on: boolean, topic = "", review = false): void {
  const hint = $("drop-hint");
  if (on) $("drop-text").textContent = review ? "Drop papers to review" : topic ? `Drop PDFs to keep them in “${topic}”` : "Drop PDFs to add them to your library";
  if (on === !hint.hidden) return;
  hint.hidden = !on;
  // Popovers are drawn above open dialogs.
  if (on) hint.showPopover?.();
  else hint.hidePopover?.();
}

export function initInbox(): void {
  $("inbox").addEventListener("click", (e) => void onClick(e));
  $("inbox").addEventListener("input", (e) => {
    if ((e.target as HTMLElement).matches("[data-search]")) onSearch(e.target as HTMLInputElement);
  });
  $("inbox").addEventListener("change", (e) => {
    const select = e.target as HTMLSelectElement;
    if (!select.matches("[data-move]")) return;
    void moveTo(items[Number(select.closest<HTMLElement>("li[data-item]")!.dataset.item)], select.value);
  });

  // Capturing, so the note editor doesn't insert the file as text.
  let hide: number | undefined;
  window.addEventListener(
    "dragover",
    (e) => {
      if (!hasFiles(e) || isFileField(e) || intoNote(e)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer!.dropEffect = online() ? "copy" : "none";
      if (online()) showHint(true, topicAt(e), forReviews(e));
      // dragover repeats while the file is over the page; dragleave is unreliable.
      window.clearTimeout(hide);
      hide = window.setTimeout(() => showHint(false), 300);
    },
    true,
  );
  window.addEventListener(
    "drop",
    (e) => {
      if (!hasFiles(e) || isFileField(e) || intoNote(e)) return;
      e.preventDefault();
      e.stopPropagation();
      showHint(false);
      if (!app.store && !app.localLibrary) return;
      const files = [...e.dataTransfer!.files];
      if (online() && forReviews(e)) return void app.addReviews(files);
      // Dropped while filling in a paper's details: it is that paper's PDF.
      const field = document.querySelector<HTMLInputElement>("dialog[open] #add-save input[name=pdf]");
      if (field && files.length === 1) field.files = e.dataTransfer!.files;
      else void receive(files, topicAt(e));
    },
    true,
  );
}
