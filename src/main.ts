import "./style.css";
import { $, app, commit, esc, lib, online, readFile, showPanel } from "./app";
import { answerFrame, initAuth, signIn, signOut } from "./auth";
import { Library, SEP, TO_READ, splitList, type Article } from "./db";
import { findVenue, toBibtex } from "./lookup";
import { useFolderCache } from "./cache";
import { useFolder } from "./drive";
import { currentFolder, foldersSupported, hasAccess, pickFolder, setCurrentFolder } from "./folder";
import { getAppFolder, getMe, openInOneDrive } from "./onedrive";
import { attachPdf, refilePdf } from "./pdf";
import { acronym, hasAcronym, shortVenue } from "./venues";
import { initCalendar, renderCalendar } from "./views/calendar";
import { openCheck } from "./views/check";
import { openVenues } from "./views/venues";
import { SOURCE_LABELS, type SourceKind } from "./pdfsource";
import { closeDrawer, initNav, loadMaps } from "./views/nav";
import { filters, initSidebar, renderSidebar } from "./views/sidebar";
import { cleanPath, loadSettings, saveSettings } from "./settings";
import { Store, forgetChanges, type SyncState } from "./store";
import { putFirst } from "./readnext";
import { openAdd } from "./views/add";
import { initReviews } from "./views/reviews";
import { initScreening, screeningChanged } from "./views/screening";
import { initToday, renderToday } from "./views/today";
import { initProject } from "./views/project";
import { initWriting, refreshPages } from "./views/writing";
import { initSearch } from "./views/search";
import { initTabs, restoreTabs } from "./tabs";
import * as suggestions from "./suggestions";
import { initTopics } from "./views/topics";
import { initInbox, isUploading, refreshInbox } from "./views/inbox";
import { openImport } from "./views/importcsv";
import { openOrganise } from "./views/organise";
import { noteIndex, syncNotes } from "./notes";
import { movePaperNotes } from "./papernotes";

// Text search also looks inside notes (kept on this device after each sync).
Library.notes = noteIndex;

app.settings = loadSettings();
let signedIn = false;

/** The start-up animation, shown until the library or the start page is ready. */
function setLoading(msg: string | null) {
  $("loading").hidden = msg === null;
  if (msg === null) return;
  $("loading-text").textContent = msg;
  $("status").textContent = "";
  $("welcome").hidden = true;
}

function setStatus(msg: string) {
  setLoading(null);
  $("status").textContent = msg;
}

function showSync(state: SyncState, detail?: string) {
  const el = $("sync");
  el.hidden = false;
  el.className = `sync ${state}`;
  const n = app.store?.unsavedCount ?? 0;
  el.textContent = {
    saved: "Saved",
    unsaved: `${n} unsaved`,
    saving: "Saving…",
    error: `Save failed: ${detail ?? ""}`,
    checking: "Checking OneDrive…",
    offline: n ? `${n} unsaved, no connection` : "Not connected",
  }[state];
  el.title = state === "offline" ? `OneDrive could not be reached, so this is the copy on this device. ${detail ?? ""}` : "";
  $("save").hidden = state === "saved" || state === "saving" || state === "checking" || (state === "offline" && !n);
}

// ---------- Header, settings, tools ----------

function fillSettings() {
  ($("clientId") as HTMLInputElement).value = app.settings.clientId;
  ($("dbPath") as HTMLInputElement).value = app.settings.dbPath;
  ($("pdfFolder") as HTMLInputElement).value = app.settings.pdfFolder;
}

$("settings-btn").onclick = () => {
  closeDrawer();
  fillSettings();
  showPanel("settings");
};
$("tools-btn").onclick = () => {
  closeDrawer();
  showPanel("tools");
};
$("add-btn").onclick = () => openAdd();
$("organise-btn").onclick = () => void openOrganise();
$("import-btn").onclick = () => openImport();
$("check-btn").onclick = () => openCheck();
$("venues-btn").onclick = () => openVenues();

$("settings-save").onclick = () => {
  saveSettings({
    clientId: ($("clientId") as HTMLInputElement).value.trim(),
    dbPath: cleanPath(($("dbPath") as HTMLInputElement).value),
    pdfFolder: cleanPath(($("pdfFolder") as HTMLInputElement).value),
  });
  location.reload();
};

$("signin").onclick = () => void signIn();
$("signout").onclick = () => void forgetChanges(app.settings.dbPath).then(signOut);
$("save").onclick = () => void app.store?.save();

$("download").onclick = () => {
  const blob = new Blob([lib().export() as Uint8Array<ArrayBuffer>], { type: "application/x-sqlite3" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "overview.sqlite";
  a.click();
};

// ---------- Library list ----------

let rows: Article[] = [];

function statusOptions(selected: number | null, withAll: boolean): string {
  const all = withAll ? `<option value="">All statuses</option>` : "";
  return (
    all +
    lib()
      .statuses()
      .map((s) => {
        const label = withAll ? `${s.meaning} (${s.count})` : s.meaning;
        return `<option value="${s.read}" ${s.read === selected ? "selected" : ""}>${esc(label)}</option>`;
      })
      .join("")
  );
}

function refreshFilters() {
  renderSidebar();
  $("tag-list").innerHTML = lib()
    .allTags()
    .map((t) => `<option value="${esc(t)}">`)
    .join("");
}

function pdfBadge(a: Article): string {
  if (!a.pdf_path) return "";
  const kind = a.pdf_source ?? "unchecked";
  const label = { official: "Official", arxiv: "arXiv", submission: "Preprint", unknown: "PDF ?", tocheck: "To check", unchecked: "PDF" }[kind] ?? "PDF";
  const title = a.pdf_source_detail || (kind === "unchecked" ? "Source not checked yet" : SOURCE_LABELS[kind as SourceKind]);
  return `<span class="badge ${esc(kind)}" title="${esc(title)}">${label}</span> `;
}

function card(a: Article, i: number): string {
  const projects = (a.projects ?? "").split(SEP).filter(Boolean);
  const tags = splitList(a.tags);
  return `
    <li data-i="${i}" data-status="${a.read}">
      <button class="title" data-act="expand" aria-expanded="false" title="${esc(a.title)}"><span data-act="expand">${esc(a.title)}</span></button>
      <div class="meta">${pdfBadge(a)}<span class="authors">${esc(a.authors)}</span><span>${a.venue ? `<b>${esc(shortVenue(a.venue))}</b> ` : ""}${a.year ?? ""}</span><code>${esc(a.citekey)}</code></div>
      <div class="actions">
        <div class="group">
        <select data-act="status" aria-label="Reading status">${statusOptions(a.read, false)}</select>
        ${
          a.pdf_path
            ? `<button class="small" data-act="open">Open my PDF</button>`
            : online()
              ? `<label class="small button ghost">Attach PDF<input type="file" accept="application/pdf" data-act="attach" hidden /></label>`
              : ""
        }
        ${online() ? `<button class="small ghost" data-act="note">Note</button>` : ""}
        <button class="small ghost" data-act="edit">Edit</button>
        </div>
        <div class="group links">
        <button class="small ghost" data-act="bib"><span class="wide" data-act="bib">Copy </span>BibTeX</button>
        ${a.link ? `<a href="${esc(a.link)}" target="_blank" rel="noopener">Paper page</a>` : ""}
        ${a.pdf_link ? `<a href="${esc(a.pdf_link)}" target="_blank" rel="noopener">Online PDF</a>` : ""}
        <div class="chips">${projects.map((p) => `<span class="chip project">${esc(p)}</span>`).join("")}${tags
          .map((t) => `<span class="chip">${esc(t)}</span>`)
          .join("")}</div>
        </div>
      </div>
      <div class="editor" hidden></div>
    </li>`;
}

function renderResults() {
  const text = ($("q") as HTMLInputElement).value;
  const { papers, total } = lib().find({ text, ...filters, limit: 100 });
  rows = papers;
  $("count").textContent =
    `${total.toLocaleString()} paper${total === 1 ? "" : "s"}` + (total > rows.length ? `, showing the newest ${rows.length}` : "");
  $("results").innerHTML = rows.map(card).join("");
}

/** Re-render one card in place after a change. */
function rerender(li: HTMLElement) {
  const i = Number(li.dataset.i);
  const fresh = lib().get(rows[i].citekey, rows[i].title);
  if (!fresh) return;
  rows[i] = fresh;
  li.outerHTML = card(fresh, i);
  refreshFilters();
}

async function openNote(a: Article) {
  const popup = await import("./notepopup");
  await popup.openNotePopup(a);
}

/** Cards all have the same height; expanding one shows its full title, authors and tags. */
function expand(li: HTMLElement, on: boolean) {
  li.classList.toggle("open", on);
  li.querySelector(".title")!.setAttribute("aria-expanded", String(on));
}

function openEditor(li: HTMLElement, a: Article) {
  const box = li.querySelector<HTMLElement>(".editor")!;
  if (!box.hidden) {
    box.hidden = true;
    expand(li, false);
    return;
  }
  const mine = new Set((a.projects ?? "").split(SEP).filter(Boolean));
  box.innerHTML = `
    <div class="row">
      <label class="grow">Venue<input data-f="venue" list="venue-list" value="${esc(a.venue)}" placeholder="CVPR, BMVC, arXiv…" /></label>
      <label>Year<input data-f="year" type="number" value="${a.year ?? ""}" /></label>
    </div>
    <div class="row"><button class="small ghost" data-act="find-venue">Find the venue</button></div>
    <p class="muted" data-f="venue-msg" hidden></p>
    <label>Tags (comma-separated)<input data-f="tags" list="tag-list" value="${esc(splitList(a.tags).join(", "))}" /></label>
    <div class="checks">${lib()
      .projects()
      .map((p) => `<label class="check"><input type="checkbox" data-p="${esc(p.name)}" ${mine.has(p.name) ? "checked" : ""}/> ${esc(p.name)}</label>`)
      .join("")}</div>
    <input data-f="newProject" placeholder="New project…" />
    ${
      a.pdf_path
        ? `<label>My PDF is<select data-f="source">${(["tocheck", "official", "arxiv", "submission", "unknown"] as SourceKind[])
            .map((k) => `<option value="${k}" ${(a.pdf_source ?? "tocheck") === k ? "selected" : ""}>${SOURCE_LABELS[k]}</option>`)
            .join("")}</select></label>
           ${a.pdf_source_detail ? `<p class="muted">${esc(a.pdf_source_detail)}</p>` : ""}`
        : ""
    }
    <div class="row"><button class="small" data-act="save-edit">Save</button>
      <button class="small ghost" data-act="read-next">Read this next</button></div>`;
  box.hidden = false;
  expand(li, true);
}

/** Look the venue up online and fill it in; nothing is saved until Save. */
async function fillVenue(li: HTMLElement, a: Article) {
  const field = (name: string) => li.querySelector<HTMLInputElement>(`[data-f=${name}]`)!;
  const msg = field("venue-msg");
  msg.hidden = false;
  msg.textContent = "Looking for where it was published…";
  try {
    const found = await findVenue(a.title);
    if (found) {
      field("venue").value = found.venue;
      if (found.year) field("year").value = String(found.year);
    }
    msg.textContent = found ? `Found ${found.venue} ${found.year || ""}. Press Save to keep it.` : "Not found. Type the venue yourself.";
  } catch (err) {
    msg.textContent = `Search failed: ${(err as Error).message}. Type the venue yourself.`;
  }
}

/** Save a corrected venue or year, and move the PDF to the matching folder. False if the user cancelled. */
async function saveDetails(li: HTMLElement, a: Article): Promise<boolean> {
  let venue = li.querySelector<HTMLInputElement>("[data-f=venue]")!.value.trim();
  const year = Number(li.querySelector<HTMLInputElement>("[data-f=year]")!.value);
  if (venue === (a.venue ?? "") && year === (a.year ?? 0)) return true;
  if (venue && venue !== (a.venue ?? "") && !hasAcronym(venue)) {
    const short = prompt(`I don't know the acronym of "${venue}". It names the PDF folder, so check it:`, acronym(venue));
    if (!short?.trim()) return false;
    venue = short.trim();
  }
  await commit({ kind: "details", citekey: a.citekey, title: a.title, venue, year });
  const fresh = lib().get(a.citekey, a.title);
  if (!fresh?.pdf_path || !online()) return true;
  setStatus(`Moving the PDF of ${a.citekey}…`);
  try {
    const path = await refilePdf(fresh);
    setStatus(path ? `Moved the PDF to ${path}.` : "");
  } catch (err) {
    setStatus(`The venue is saved, but the PDF wasn't moved: ${(err as Error).message}. Tools > Organise PDFs can move it later.`);
  }
  return true;
}

async function saveEditor(li: HTMLElement, a: Article) {
  const box = li.querySelector<HTMLElement>(".editor")!;
  if (!(await saveDetails(li, a))) return;
  const tags = splitList(box.querySelector<HTMLInputElement>("[data-f=tags]")!.value);
  if (tags.join(", ") !== splitList(a.tags).join(", ")) await commit({ kind: "tags", citekey: a.citekey, title: a.title, tags });
  const mine = new Set((a.projects ?? "").split(SEP).filter(Boolean));
  for (const cb of box.querySelectorAll<HTMLInputElement>("input[data-p]")) {
    const name = cb.dataset.p!;
    if (cb.checked !== mine.has(name)) await commit({ kind: "assign", citekey: a.citekey, title: a.title, project: name, on: cb.checked });
  }
  const added = box.querySelector<HTMLInputElement>("[data-f=newProject]")!.value.trim();
  if (added) await commit({ kind: "assign", citekey: a.citekey, title: a.title, project: added, on: true });
  const source = box.querySelector<HTMLSelectElement>("[data-f=source]")?.value;
  if (source && source !== (a.pdf_source ?? "tocheck")) {
    // Keep the page-1 suggestion only while the PDF is still to check.
    const detail = source === "tocheck" ? a.pdf_source_detail ?? "" : "confirmed by hand";
    await commit({ kind: "pdfsource", citekey: a.citekey, title: a.title, source, detail });
  }
  rerender(li);
}

// One delegated handler for every card.
$("results").addEventListener("click", async (e) => {
  const target = e.target as HTMLElement;
  const act = target.dataset.act;
  const li = target.closest<HTMLElement>("li[data-i]");
  if (!li) return;
  const a = rows[Number(li.dataset.i)];
  // Anywhere on the card that isn't a control opens the note (but not when selecting text).
  if (!act && online() && !target.closest("button, a, input, select, label, .editor") && !window.getSelection()?.toString()) void openNote(a);
  if (!act) return;
  // The reader (pdf.js, notes) is loaded on first use to keep startup fast.
  if (act === "note") void openNote(a);
  if (act === "open") void import("./reader").then((r) => r.openPaper(a));
  if (act === "expand") expand(li, !li.classList.contains("open"));
  if (act === "edit") openEditor(li, a);
  if (act === "find-venue") await fillVenue(li, a);
  if (act === "save-edit") await saveEditor(li, a);
  if (act === "read-next") {
    if (a.read !== TO_READ) await commit({ kind: "status", citekey: a.citekey, title: a.title, read: TO_READ });
    await putFirst(a);
    rerender(li);
    setStatus(`“${a.title}” is first in Read next.`);
  }
  if (act === "bib") {
    await navigator.clipboard.writeText(
      toBibtex({ ...a, authors: splitList(a.authors), venue: a.venue ?? "", year: a.year ?? "", link: a.link ?? "" }),
    );
    target.closest("button")!.textContent = "Copied";
  }
});

$("results").addEventListener("change", async (e) => {
  const target = e.target as HTMLInputElement;
  const li = target.closest<HTMLElement>("li[data-i]");
  if (!li) return;
  const a = rows[Number(li.dataset.i)];
  if (target.dataset.act === "status") {
    li.dataset.status = target.value; // sets the card colour
    await commit({ kind: "status", citekey: a.citekey, title: a.title, read: Number(target.value) });
    refreshFilters();
  }
  if (target.dataset.act === "attach" && target.files?.[0]) {
    setStatus(`Uploading the PDF for ${a.citekey}…`);
    try {
      const path = await attachPdf(a, await readFile(target.files[0]));
      setStatus(`Saved ${path}.`);
      rerender(li);
    } catch (err) {
      setStatus(`Upload failed: ${(err as Error).message}`);
    }
  }
});

let searchTimer: number | undefined;
$("q").oninput = () => {
  window.clearTimeout(searchTimer);
  searchTimer = window.setTimeout(renderResults, 200);
};
initTabs();
initNav();
initSidebar(renderResults);
initInbox();
initTopics();
initCalendar();
initReviews();
initToday();
initWriting();
initProject();
initScreening();
initSearch();

app.refresh = () => {
  refreshFilters();
  renderResults();
  renderCalendar();
  renderToday();
  screeningChanged();
  if (app.openReviews) app.showReviews(true);
};

function showLibrary() {
  $("library").hidden = false;
  $("welcome").hidden = true;
  $("tools-btn").hidden = false;
  $("add-btn").hidden = false;
  $("search-btn").hidden = false;
  $("organise-btn").hidden = !online();
  setStatus("");
  app.showToday(true);
  app.refresh();
  void restoreTabs().then(loadMaps);
  void refreshInbox();
  if (online()) void suggestions.start(app.settings.dbPath);
  if (online())
    void syncNotes()
      .then(() => app.refresh())
      .catch(() => undefined)
      .then(refreshPages)
      .then(movePaperNotes)
      .then((moved) => (moved ? syncNotes().then(refreshPages) : undefined))
      .catch((err) => console.error("Moving the notes of papers failed", err));
}

// ---------- Working in a folder on this computer ----------

/** Save everything, then start again with the chosen folder (or OneDrive). */
async function restart() {
  await app.closeMap();
  await app.store?.save();
  location.reload();
}

async function chooseFolder() {
  try {
    const folder = await pickFolder();
    if (!folder) return;
    setCurrentFolder(folder.id);
    if (app.store || app.localLibrary) await restart();
    else await openFolder(folder);
  } catch (err) {
    showPanel(null);
    setStatus(`Could not open the folder: ${(err as Error).message}`);
  }
}

async function openFolder({ id, handle }: { id: string; handle: FileSystemDirectoryHandle }) {
  if (!(await hasAccess(handle, true))) {
    setStatus(`The browser needs your permission to use the folder "${handle.name}".`);
    return;
  }
  useFolder(handle);
  useFolderCache(id);
  $("account").textContent = `Working in the folder "${handle.name}" on this computer. Nothing is read from or sent to OneDrive.`;
  $("use-onedrive").hidden = false;
  await openStore();
}

document.querySelectorAll<HTMLButtonElement>(".choose-folder").forEach((b) => {
  b.hidden = !foldersSupported;
  b.onclick = () => void chooseFolder();
});
document.querySelectorAll<HTMLElement>(".no-folders").forEach((p) => (p.hidden = foldersSupported));
document.querySelectorAll<HTMLElement>(".use-onedrive").forEach((b) => {
  b.onclick = () => {
    setCurrentFolder(null);
    void restart();
  };
});

// A single database file: useful for trying the app out.
$("local-file").onchange = async (e) => {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (!file) return;
  try {
    setLoading("Opening the database…");
    app.localLibrary = await Library.open(await readFile(file));
    showLibrary();
  } catch (err) {
    $("welcome").hidden = false;
    setStatus((err as Error).message);
  }
};

// Upload pending changes when the app is hidden or closed (they are kept locally anyway).
window.addEventListener("beforeunload", (e) => {
  if (isUploading()) e.preventDefault();
  if (app.store?.unsavedCount) {
    void app.store.save();
    e.preventDefault();
  }
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden" && app.store?.unsavedCount) void app.store.save();
  // OneDrive could not be reached when the app was opened: try again.
  if (document.visibilityState === "visible") void app.store?.check();
  // Bring in what another device did, and save what is only here.
  if (app.store) void suggestions.sync();
});
window.addEventListener("online", () => {
  void app.store?.check();
  if (app.store) void suggestions.sync();
});

// ---------- Start ----------

async function openStore() {
  const path = app.settings.dbPath;
  const store = new Store(path);
  store.onState = showSync;
  store.onUpdate = () => {
    app.refresh();
    app.redrawMap();
  };
  try {
    await store.open(setLoading);
    app.store = store;
    void store.check();
    showLibrary();
  } catch (err) {
    $("welcome").hidden = false;
    setStatus(`Could not open ${path}: ${(err as Error).message}`);
  }
}

/** Who is signed in, for the settings. Nothing waits for it. */
async function showAccount() {
  const [me, folder] = await Promise.all([getMe(), getAppFolder()]);
  $("account").innerHTML =
    `Signed in as ${esc(me.displayName)}. The app can only see its own OneDrive folder: ` +
    `<a href="${esc(openInOneDrive(folder))}" target="_blank" rel="noopener">${esc(folder.name)}</a>. Paths below are inside it.`;
}

async function start() {
  if (await answerFrame()) return;
  const { settings } = app;

  const folder = await currentFolder();
  if (folder) {
    if (await hasAccess(folder.handle, false)) return openFolder(folder);
    // The browser only lets us ask for the folder again after a click.
    setLoading(null);
    $("welcome").hidden = false;
    $("welcome-new").hidden = true;
    $("welcome-folder").hidden = false;
    $("reopen-folder").textContent = `Open "${folder.handle.name}"`;
    $("reopen-folder").onclick = () => void openFolder(folder);
    return;
  }

  if (!settings.clientId) {
    $("welcome").hidden = false;
    $("signin").hidden = true;
    setStatus("Add the Microsoft app (client) ID in Settings to connect to OneDrive.");
    return;
  }
  try {
    signedIn = !!(await initAuth(settings.clientId));
  } catch (err) {
    setStatus(`Sign-in error: ${(err as Error).message}`);
  }
  $("signout").hidden = !signedIn;
  if (!signedIn) {
    $("loading").hidden = true; // a sign-in error stays on screen
    $("welcome").hidden = false;
    return;
  }

  const opened = openStore();
  void showAccount().catch(() => undefined);
  await opened;
}

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  // Keeps a copy of the app itself, so it opens without internet.
  void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`).catch(() => undefined);
}

void start();
