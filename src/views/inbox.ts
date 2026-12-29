// "PDFs to add": PDFs dropped on the app wait in PDFs/_Scratch while their paper is
// looked up. Each one is then added as a new paper, or attached to the paper it
// belongs to when that is already in the library. Nothing is added without a click.

import { $, app, closePanel, commit, esc, lib, online, openPanel, readFile, showPanel, today } from "../app";
import { get, set } from "../cache";
import { makeCitekey, uniqueCitekey } from "../citekey";
import { normTitle, type Article } from "../db";
import * as drive from "../drive";
import { articleKey, findInLibrary, findOnline, readPageOne, type Match, type PageOne } from "../identify";
import { queryFromFileName, type Candidate } from "../lookup";
import { shortVenue } from "../venues";
import * as scratch from "../scratch";
import { openAdd } from "./add";
import { filters } from "./sidebar";

interface Item {
  file: scratch.ScratchFile;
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
/** Files dealt with since the app opened: a listing asked for just before may still have them. */
const gone = new Set<string>();
let running = false;
let uploading = 0;
let searchTimer: number | undefined;

const dialog = () => $("inbox").closest("dialog")!;
const errorText = (err: unknown) => (err as Error).message;

/** Whether PDFs are still being stored: closing the page now would lose them. */
export const isUploading = () => uploading > 0;

function newItem(file: scratch.ScratchFile): Item {
  return {
    file, state: "waiting", message: "", page: null, candidates: null, chosen: null,
    match: null, rejected: new Set(), current: null, identical: false, picking: false,
  };
}

// ---------- Getting PDFs in ----------

/** Store dropped or chosen PDFs in _Scratch and show them. */
export async function receive(files: File[]): Promise<void> {
  if (!online()) {
    alert("PDFs can't be added when only a database file is open.");
    return;
  }
  const pdfs = files.filter((f) => /\.pdf$/i.test(f.name) || f.type === "application/pdf");
  if (!pdfs.length) {
    alert("Only PDF files can be added.");
    return;
  }
  if (!dialog().open) {
    renderPanel();
    // Over the other panels, so a form being filled in is still there after.
    openPanel("inbox");
    renderAll();
  }
  uploading += pdfs.length;
  // The files already waiting must be known first, or one dropped twice would show twice.
  await refreshInbox();
  for (const f of pdfs) {
    const item = newItem({ id: "", name: f.name, path: "", webUrl: "", lastModified: "" });
    item.state = "working";
    item.message = `Saving in ${scratch.scratchFolder()}…`;
    items.unshift(item);
    renderAll();
    try {
      const bytes = await readFile(f);
      // Some sites answer with a web page instead of the PDF.
      if (!new TextDecoder("latin1").decode(bytes.subarray(0, 1024)).includes("%PDF")) throw new Error("this is not a PDF");
      item.file = await scratch.addToScratch(f.name, bytes);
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
  let files: scratch.ScratchFile[];
  try {
    files = await scratch.listScratch();
  } catch {
    return; // keep the list we have
  }
  const known = new Map(items.map((i) => [i.file.path, i]));
  const unsaved = items.filter((i) => !i.file.path);
  items = [...unsaved, ...files.filter((f) => !gone.has(f.path)).sort((a, b) => b.lastModified.localeCompare(a.lastModified)).map((f) => {
    const old = known.get(f.path);
    return old && (old.file.lastModified === f.lastModified || old.state === "working") ? old : newItem(f);
  })];
  renderAll();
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
  const waiting = new Set(items.map((i) => i.file.path));
  for (const path of Object.keys(all)) if (!waiting.has(path)) delete all[path];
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
    for (let item; dialog().open && (item = items.find((i) => i.state === "waiting" && i.file.path)); ) await identify(item);
  } finally {
    running = false;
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

// ---------- Actions ----------

const isNew = (i: Item) => i.state === "ready" && !i.match && !!i.chosen;
const isMissingPdf = (i: Item) => i.state === "ready" && !!i.match?.sure && !i.current;
const isEasy = (i: Item) => !i.picking && (isNew(i) || isMissingPdf(i));

/** Run an action on an item that takes it out of the list. */
async function finish(item: Item, message: string, title: string | null, action: () => Promise<string>): Promise<void> {
  step(item, message);
  try {
    const done = await action();
    gone.add(item.file.path);
    items = items.filter((i) => i !== item);
    $("inbox-msg").textContent = done;
    app.refresh();
    app.redrawMap();
  } catch (err) {
    // Look again: the paper may have been added, or have a PDF now.
    await settle(item).catch(() => undefined);
    item.state = "ready";
    item.message = `That didn't work: ${errorText(err)}`;
  }
  renderAll();
  if (title) await resettle(title);
}

const attach = (item: Item, a: Article) =>
  finish(item, "Moving the PDF…", a.title, async () => {
    await scratch.fileAs(item.file, a, item.page!.source);
    return `Attached the PDF to ${a.citekey}.`;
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
    await scratch.fileAs(item.file, lib().get(citekey, c.title)!, item.page!.source);
    return `Added ${citekey}.`;
  });
}

const easy = (item: Item) => (item.match ? attach(item, item.match.article) : addNew(item));

/** Add everything that needs no decision. Items are checked again after each one, so two copies of a paper are not both added. */
async function addAll(): Promise<void> {
  const list = items.filter(isEasy);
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

async function remove(item: Item): Promise<void> {
  const where = drive.hasRecycleBin() ? "It goes to the OneDrive recycle bin." : "It is deleted from this computer.";
  // Nothing is lost when the library has the very same file.
  if (!item.identical && !confirm(`Delete ${item.file.name}? ${where}`)) return;
  await finish(item, "Deleting…", null, async () => {
    await drive.removeItem(item.file.id);
    const a = item.identical && item.match?.article;
    // The database may not have known about the PDF that is there.
    if (a && item.current && a.pdf_path !== item.current.path)
      await commit({ kind: "pdf", citekey: a.citekey, title: a.title, path: item.current.path, date: today() });
    return `Deleted ${item.file.name}.`;
  });
}

async function preview(item: Item): Promise<void> {
  const viewer = await import("../viewer");
  showPanel(null);
  await viewer.previewPdf(item.file.path, item.file.name, () => void openInbox());
}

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
        return `Kept both PDFs of ${a!.citekey}.`;
      });
    case "replace":
      return finish(item, "Moving the PDFs…", a!.title, async () => {
        await scratch.replaceCurrent(item.file, a!, item.current!, item.page!.source);
        return `${a!.citekey} now uses the new PDF. The previous one is kept next to it.`;
      });
    case "remove": return remove(item);
    case "dismiss":
      items = items.filter((i) => i !== item);
      return renderAll();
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

const paperMeta = (p: { authors: string[] | string | null; venue: string | null; year: number | null }, citekey = "") => {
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
    const marks = lib().highlights(a.citekey, a.title).length;
    return `${problem}<p class="verdict ask">Already in your library, with another PDF${
      a.pdf_source && a.pdf_source !== "tocheck" && a.pdf_source !== "unknown" ? ` (${esc(a.pdf_source)})` : ""
    }:</p>${known}${others}
      <p class="muted">The new file ${item.page!.source.detail && item.page!.source.kind !== "unknown" ? `looks like: ${esc(item.page!.source.detail)}` : "has no mark saying where it is from"}.${
        marks ? ` Your ${marks} highlight${marks === 1 ? " was" : "s were"} made on the current PDF and may be misplaced on another version.` : ""
      }</p>${row(
        button("both", "Keep both, open the current one", true),
        button("replace", "Keep both, open the new one"),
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
  return `${problem}<p class="verdict ask">${item.candidates?.length ? "Not sure which paper this is. Is it one of these?" : "The paper was not found."}</p>${pickerHtml(item)}${row(
    button("remove", "Delete"),
  )}`;
}

function itemHtml(item: Item): string {
  return `<div class="file-name"><code>${esc(item.file.name)}</code>${item.file.path ? `<button type="button" class="link" data-act="preview">Open</button>` : ""}</div>${bodyHtml(item)}`;
}

/** Draw one item again, so a search being typed in another one is kept. */
function render(item: Item): void {
  const li = $("inbox").querySelector<HTMLElement>(`li[data-item="${items.indexOf(item)}"]`);
  if (li) li.innerHTML = itemHtml(item);
  renderCounts();
}

function renderCounts(): void {
  const n = items.filter((i) => i.file.path).length;
  $("inbox-btn").hidden = !n;
  $("inbox-btn").innerHTML = `${n}<span class="wide"> PDF${n === 1 ? "" : "s"}</span> to add`;
  const all = document.getElementById("inbox-all") as HTMLButtonElement | null;
  if (!all) return;
  const ready = items.filter(isEasy).length;
  all.hidden = ready < 2;
  all.textContent = `Add all ${ready} that were found`;
}

function renderAll(): void {
  const list = document.getElementById("inbox-list");
  if (list) {
    list.innerHTML = items.map((i, n) => `<li data-item="${n}">${itemHtml(i)}</li>`).join("");
    $("inbox-empty").hidden = items.length > 0;
  }
  renderCounts();
}

/** Build the panel once per opening, so the status and project chosen for new papers are kept while working. */
function renderPanel(): void {
  $("inbox").innerHTML = `
    <h2>PDFs to add</h2>
    <p class="muted">Drop PDFs anywhere in the app. They wait in <code>${esc(scratch.scratchFolder())}</code> until you add them, so you can also close this and do it later.</p>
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
    if (files.length) void receive(files);
  };
}

export async function openInbox(): Promise<void> {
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

function showHint(on: boolean): void {
  const hint = $("drop-hint");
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
  $("inbox-btn").onclick = () => void openInbox();

  // Capturing, so the note editor doesn't insert the file as text.
  let hide: number | undefined;
  window.addEventListener(
    "dragover",
    (e) => {
      if (!hasFiles(e) || isFileField(e)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer!.dropEffect = online() ? "copy" : "none";
      if (online()) showHint(true);
      // dragover repeats while the file is over the page; dragleave is unreliable.
      window.clearTimeout(hide);
      hide = window.setTimeout(() => showHint(false), 300);
    },
    true,
  );
  window.addEventListener(
    "drop",
    (e) => {
      if (!hasFiles(e) || isFileField(e)) return;
      e.preventDefault();
      e.stopPropagation();
      showHint(false);
      if (!app.store && !app.localLibrary) return;
      const files = [...e.dataTransfer!.files];
      // Dropped while filling in a paper's details: it is that paper's PDF.
      const field = document.querySelector<HTMLInputElement>("dialog[open] #add-save input[name=pdf]");
      if (field && files.length === 1) field.files = e.dataTransfer!.files;
      else void receive(files);
    },
    true,
  );
}
