import "./style.css";
import { initAuth, signIn, signOut } from "./auth";
import { Library, type Change, type Status } from "./db";
import { getAppFolder, getMe } from "./onedrive";
import { cleanPath, loadSettings, saveSettings } from "./settings";
import { Store, type SyncState } from "./store";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

let settings = loadSettings();
let localLibrary: Library | null = null;
let store: Store | null = null;
let statuses: Status[] = [];
let signedIn = false;

/** The open database. The store may swap it for a newer copy after a save conflict. */
const current = (): Library | null => store?.library ?? localLibrary;

function setStatus(msg: string) {
  $("status").textContent = msg;
}

function showSync(state: SyncState, detail?: string) {
  const el = $("sync");
  el.hidden = false;
  el.className = `sync ${state}`;
  const n = store?.unsavedCount ?? 0;
  el.textContent = {
    saved: "Saved to OneDrive",
    unsaved: `${n} unsaved change${n === 1 ? "" : "s"}`,
    saving: "Saving…",
    error: `Save failed: ${detail ?? ""}`,
  }[state];
  $("save").hidden = state === "saved" || state === "saving";
}

// ---------- Settings ----------

function fillSettings() {
  ($("clientId") as HTMLInputElement).value = settings.clientId;
  ($("dbPath") as HTMLInputElement).value = settings.dbPath;
  ($("pdfFolder") as HTMLInputElement).value = settings.pdfFolder;
}

$("settings-btn").onclick = () => {
  fillSettings();
  $("settings").hidden = !$("settings").hidden;
};

$("settings-save").onclick = () => {
  settings = {
    clientId: ($("clientId") as HTMLInputElement).value.trim(),
    dbPath: cleanPath(($("dbPath") as HTMLInputElement).value),
    pdfFolder: cleanPath(($("pdfFolder") as HTMLInputElement).value),
  };
  saveSettings(settings);
  location.reload();
};

$("signin").onclick = () => void signIn();
$("signout").onclick = () => void signOut();
$("save").onclick = () => void store?.save();

// ---------- Library view ----------

function statusOptions(selected: number | null, withAll: boolean): string {
  const all = withAll ? `<option value="">All statuses</option>` : "";
  return (
    all +
    statuses
      .map((s) => {
        const label = withAll ? `${s.meaning} (${s.count})` : s.meaning;
        return `<option value="${s.read}" ${s.read === selected ? "selected" : ""}>${esc(label)}</option>`;
      })
      .join("")
  );
}

function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function renderResults() {
  const library = current();
  if (!library) return;
  const text = ($("q") as HTMLInputElement).value;
  const filter = ($("read-filter") as HTMLSelectElement).value;
  const rows = library.search({ text, read: filter === "" ? null : Number(filter), limit: 100 });
  $("count").textContent =
    rows.length === 100 ? "Showing the first 100 matches" : `${rows.length} match${rows.length === 1 ? "" : "es"}`;

  const list = $("results");
  list.innerHTML = rows
    .map(
      (a, i) => `
      <li>
        <div class="title">${esc(a.title)}</div>
        <div class="meta">${esc(a.authors)}${a.venue ? ` · ${esc(a.venue)}` : ""}${a.year ? ` ${a.year}` : ""} · <code>${esc(a.citekey)}</code>${a.tags ? ` · ${esc(a.tags)}` : ""}</div>
        <div class="actions">
          <select data-i="${i}">${statusOptions(a.read, false)}</select>
          ${a.link ? `<a href="${esc(a.link)}" target="_blank" rel="noopener">Paper page</a>` : ""}
          ${a.pdf_link ? `<a href="${esc(a.pdf_link)}" target="_blank" rel="noopener">Online PDF</a>` : ""}
        </div>
      </li>`,
    )
    .join("");

  list.querySelectorAll<HTMLSelectElement>("select[data-i]").forEach((sel) => {
    sel.onchange = async () => {
      const a = rows[Number(sel.dataset.i)];
      const change: Change = { kind: "status", citekey: a.citekey, title: a.title, read: Number(sel.value) };
      if (store) await store.change(change);
      else localLibrary?.apply(change);
      refreshStatusFilter();
    };
  });
}

function refreshStatusFilter() {
  const library = current();
  if (!library) return;
  statuses = library.statuses();
  const sel = $("read-filter") as HTMLSelectElement;
  const chosen = sel.value;
  sel.innerHTML = statusOptions(chosen === "" ? null : Number(chosen), true);
  sel.value = chosen;
}

let searchTimer: number | undefined;
$("q").oninput = () => {
  window.clearTimeout(searchTimer);
  searchTimer = window.setTimeout(renderResults, 200);
};
$("read-filter").onchange = renderResults;

function showLibrary(lib: Library) {
  refreshStatusFilter();
  $("library").hidden = false;
  $("welcome").hidden = true;
  setStatus(`${lib.total().toLocaleString()} references`);
  renderResults();
}

$("download").onclick = () => {
  const library = current();
  if (!library) return;
  const blob = new Blob([library.export() as Uint8Array<ArrayBuffer>], { type: "application/x-sqlite3" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "overview.sqlite";
  a.click();
};

// Local-file mode: no OneDrive, useful for trying the app out.
$("local-file").onchange = async (e) => {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (!file) return;
  try {
    setStatus("Opening…");
    localLibrary = await Library.open(new Uint8Array(await file.arrayBuffer()));
    showLibrary(localLibrary);
    $("download").hidden = false;
  } catch (err) {
    setStatus((err as Error).message);
  }
};

// Warn before closing with an upload still to do (changes are kept locally anyway).
window.addEventListener("beforeunload", (e) => {
  if (store?.unsavedCount) {
    void store.save();
    e.preventDefault();
  }
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden" && store?.unsavedCount) void store.save();
});

// ---------- Start ----------

async function start() {
  if (!settings.clientId) {
    $("welcome").hidden = false;
    $("signin").hidden = true;
    setStatus("Add the Microsoft app (client) ID in Settings (⚙) to connect to OneDrive.");
    return;
  }
  try {
    const account = await initAuth(settings.clientId);
    signedIn = !!account;
  } catch (err) {
    setStatus(`Sign-in error: ${(err as Error).message}`);
  }
  $("signout").hidden = !signedIn;
  if (!signedIn) {
    $("welcome").hidden = false;
    return;
  }

  try {
    const me = await getMe();
    const folder = await getAppFolder();
    $("account").innerHTML =
      `Signed in as ${esc(me.displayName)}. The app can only see its own OneDrive folder: ` +
      `<a href="${esc(folder.webUrl)}" target="_blank" rel="noopener">${esc(folder.name)}</a>. Paths below are inside it.`;
  } catch (err) {
    setStatus(`Could not reach OneDrive: ${(err as Error).message}`);
    return;
  }

  if (!settings.dbPath) {
    fillSettings();
    $("settings").hidden = false;
    setStatus("Set the database path in Settings.");
    return;
  }

  store = new Store(settings.dbPath);
  store.onState = showSync;
  try {
    await store.open(setStatus);
    showLibrary(store.library);
  } catch (err) {
    setStatus(`Could not open ${settings.dbPath}: ${(err as Error).message}`);
  }
}

void start();
