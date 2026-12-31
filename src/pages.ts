// The files of the Dailies and Notes tabs, laid out as in Romain's Obsidian folders:
//   Dailies/2024/09_Sep/24-09-18.md   the note of a day
//   Notes/<any folders>/<name>.md     free notes
//   Papers/<citekey>.md               the notes of papers (see notes.ts): only linked to and searched from here
//   Papers/_Scratch/<topic>/<PDF>.md  the notes of PDFs in Scratch (see scratchnotes.ts)
//   <folder of a note>/attachments/   images and files added to the notes of that folder
// The list of files, and the text of the notes, are kept on this device: for search, links and offline.

import { lib } from "./app";
import { del, get, set } from "./cache";
import { LINK } from "./cite";
import * as drive from "./drive";
import { NOTES_FOLDER, PAPERS_FOLDER, noteIndex, notePath, notePending } from "./notes";

/** "dailies", as in Obsidian, is the same folder on OneDrive, on a Mac and on Windows. */
export const DAILIES_FOLDER = "Dailies";
/** Where the app put daily notes before the Dailies tab: Daily/YYYY-MM-DD.md. They are moved to the new place. */
const OLD_DAILIES = "Daily";
const ATTACHMENTS = "attachments";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const FOLDERS = [DAILIES_FOLDER, OLD_DAILIES, NOTES_FOLDER, PAPERS_FOLDER];
const DEPTH = 8;
const INDEX_KEY = "pages:index";

interface PageFile {
  id: string;
  modified: string;
  /** Only for notes that aren't directly in Notes/ or Papers/: the text of those is in noteIndex. */
  text?: string;
}

/** Every file of the two tabs, by path. */
const files = new Map<string, PageFile>();
let listed = false;

/** Called when the list or a text changed. */
export const pagesHooks = { changed: (): void => {} };

export const folderOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf("/")));
export const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");
const isNote = (path: string) => /\.md$/i.test(path);
const under = (path: string, folder: string) => path.toLowerCase().startsWith(`${folder.toLowerCase()}/`);
const inPapers = (path: string) => folderOf(path).toLowerCase() === PAPERS_FOLDER.toLowerCase();
/** Directly in Notes/ or Papers/: what syncNotes() reads. */
const isTop = (path: string) => folderOf(path).toLowerCase() === NOTES_FOLDER.toLowerCase() || inPapers(path);
/** In Notes/ only until it is moved. */
export const isPaperNote = (path: string): boolean => isTop(path) && (inPapers(path) || !files.has(notePath(nameOf(path)))) && !!lib().byCitekey(nameOf(path));

// ---------- Days ----------

/** The day a name stands for: "24-09-18" or "2024-09-18". */
export function dayOf(name: string): string | null {
  const m = /^(?:20)?(\d\d)-(\d\d)-(\d\d)$/.exec(name);
  if (!m || Number.isNaN(Date.parse(`20${m[1]}-${m[2]}-${m[3]}T00:00:00Z`))) return null;
  return `20${m[1]}-${m[2]}-${m[3]}`;
}

const newDailyPath = (day: string) => `${DAILIES_FOLDER}/${day.slice(0, 4)}/${day.slice(5, 7)}_${MONTHS[Number(day.slice(5, 7)) - 1]}/${day.slice(2)}.md`;

const isDaily = (path: string) => isNote(path) && (under(path, DAILIES_FOLDER) || under(path, OLD_DAILIES)) && !!dayOf(nameOf(path));

/** The notes of days that exist, by day. */
export function dailies(): Map<string, string> {
  const out = new Map<string, string>();
  for (const path of files.keys()) {
    if (!isDaily(path)) continue;
    const day = dayOf(nameOf(path))!;
    if (!out.has(day) || under(path, DAILIES_FOLDER)) out.set(day, path);
  }
  return out;
}

/** The file of a day's note, whether it exists or not. */
export async function dailyPath(day: string): Promise<string> {
  // Written offline when the folder was "dailies".
  const lower = newDailyPath(day).replace(DAILIES_FOLDER, "dailies");
  if (await notePending(lower)) return lower;
  const known = dailies().get(day);
  if (known && !under(known, OLD_DAILIES)) return known;
  const old = known ?? `${OLD_DAILIES}/${day}.md`;
  // Written offline there: it is uploaded first, and moved the next time.
  if (await notePending(old)) return old;
  if (!known && listed) return newDailyPath(day);
  return (await moveOld(old)) ? newDailyPath(day) : old;
}

/** Files on their way to the new place, by their old path. */
const moving = new Map<string, Promise<boolean>>();
let moves = 0;

/** Move a day's note from the old place. False if it is still there. */
function moveOld(old: string): Promise<boolean> {
  let move = moving.get(old);
  if (!move) {
    move = (async () => {
      const now = newDailyPath(dayOf(nameOf(old))!);
      let there = files.has(old);
      try {
        const item = await drive.getItemOrNull(old);
        if (!item) return true;
        there = true;
        // Both are there: the one in the new place is the day's note, the old one stays as a file of its own.
        if (await drive.getItemOrNull(now)) return true;
        await drive.moveItem(item.id, folderOf(now), `${nameOf(now)}.md`);
        moves++;
        const was = files.get(old);
        files.delete(old);
        if (was) files.set(now, { ...was, id: "", modified: "" });
        return true;
      } catch {
        return !there;
      }
    })().finally(() => moving.delete(old));
    moving.set(old, move);
  }
  return move;
}

let named = false;

/** Give a folder copied as "dailies" its capital. Only its name on OneDrive depends on it. */
async function nameFolder(): Promise<void> {
  if (named) return;
  named = true;
  try {
    const item = await drive.getItemOrNull(DAILIES_FOLDER);
    if (item && item.name !== DAILIES_FOLDER) await drive.moveItem(item.id, "", DAILIES_FOLDER);
  } catch {
    // It works with either name.
  }
}

/** Every Markdown file of the Dailies tab, days or not. */
export const dailyFiles = (): string[] => [...files.keys()].filter((p) => isNote(p) && !isDrawing(p) && (under(p, DAILIES_FOLDER) || under(p, OLD_DAILIES)));

// ---------- Notes ----------

/** Free notes: everything in Notes/ but the notes of papers. */
export const freeNotes = (): string[] => [...files.keys()].filter((p) => isNote(p) && !isDrawing(p) && under(p, NOTES_FOLDER) && !isPaperNote(p));

/** Drawings with a place of their own among the notes: the others are in the attachments of a note. */
export const freeDrawings = (): string[] => [...files.keys()].filter((p) => isDrawing(p) && under(p, NOTES_FOLDER) && !/\/attachments\//i.test(p));

/** Where the notes of a project are. */
export const projectFolder = (project: string): string => `${NOTES_FOLDER}/${cleanName(project)}`;

/** The notes and drawings of a project. */
export const projectPages = (project: string): string[] => [...freeNotes(), ...freeDrawings()].filter((p) => under(p, projectFolder(project)));

/** When a file was last changed, "" if that was here and just now. */
export const pageModified = (path: string): string => files.get(path)?.modified ?? "";

/** Every drawing, those of notes included. */
export const allDrawings = (): string[] => [...files.keys()].filter(isDrawing);

/** Of a drawing, only the texts are of use here. */
const kept = (path: string, text: string) => (isDrawing(path) ? text.replace(/^(?:%%[ \t]*\n)?#+ Drawing[ \t]*$[\s\S]*/m, "") : text);

export const pageText = (path: string): string => (isTop(path) ? noteIndex.get(nameOf(path)) : files.get(path)?.text) ?? "";

/** Read the list of files again, and the text of the notes that changed. */
export async function syncPages(): Promise<void> {
  if (!files.size) for (const [path, f] of Object.entries((await get<Record<string, PageFile>>(INDEX_KEY)) ?? {})) files.set(path, f);
  const list = async () => (await Promise.all(FOLDERS.map((f) => drive.listFolder(f, DEPTH)))).flat();
  await nameFolder();
  const before = moves;
  let found = await list();
  const taken = new Set(found.filter((f) => isDaily(f.path) && under(f.path, DAILIES_FOLDER)).map((f) => dayOf(nameOf(f.path))));
  for (const { path } of found) {
    if (!isDaily(path) || !under(path, OLD_DAILIES) || taken.has(dayOf(nameOf(path)))) continue;
    // Not under the hands of someone writing in it.
    if (document.querySelector(`[data-note-path="${CSS.escape(path)}"]`) || (await notePending(path))) continue;
    await moveOld(path);
  }
  if (moves !== before) found = await list();
  const todo: { path: string; id: string }[] = [];
  const there = new Set(found.map((f) => f.path));
  for (const path of [...files.keys()]) if (!there.has(path)) files.delete(path);
  for (const f of found) {
    const old = files.get(f.path);
    const same = old && old.modified === f.lastModified;
    files.set(f.path, { id: f.id, modified: f.lastModified, text: old?.text });
    if (isNote(f.path) && !isTop(f.path) && (!same || old.text === undefined)) todo.push(f);
  }
  listed = true;
  pagesHooks.changed();
  const worker = async () => {
    for (let f = todo.pop(); f; f = todo.pop()) {
      const entry = files.get(f.path);
      try {
        const text = new TextDecoder().decode(await drive.downloadById(f.id));
        if (entry) entry.text = kept(f.path, text);
      } catch {
        // Looked at again next time.
        if (entry) entry.modified = "";
      }
    }
  };
  if (todo.length) {
    await Promise.all(Array.from({ length: 6 }, worker));
    pagesHooks.changed();
  }
  await keepIndex();
}

const keepIndex = () => set(INDEX_KEY, Object.fromEntries(files));

/** A note was saved here. */
export function pageSaved(path: string, text: string): void {
  if (!FOLDERS.some((f) => under(path, f))) return;
  const isNew = !files.has(path);
  // Without a date, its text is read again at the next sync.
  files.set(path, { id: files.get(path)?.id ?? "", modified: "", text: isTop(path) ? undefined : kept(path, text) });
  void keepIndex();
  if (isNew) pagesHooks.changed();
}

export function pageRemoved(path: string): void {
  files.delete(path);
  void keepIndex();
  pagesHooks.changed();
}

export interface Hit {
  path: string;
  snippet: string;
}

export const wordsOf = (query: string): string[] => query.toLowerCase().split(/\s+/).filter(Boolean);

export function hasWords(text: string, words: string[]): boolean {
  const low = text.toLowerCase();
  return words.every((w) => low.includes(w));
}

/** The part of a text around the first of the words, on one line. */
export function excerpt(text: string, words: string[]): string {
  const low = text.toLowerCase();
  const first = Math.min(...words.map((w) => low.indexOf(w)).filter((i) => i >= 0), text.length);
  let at = first === text.length ? 0 : Math.max(0, first - 30);
  // From the start of the line, or at least of a word.
  const line = text.lastIndexOf("\n", first - 1) + 1;
  const word = text.indexOf(" ", at) + 1;
  if (at && line >= at) at = line;
  else if (at && word && word <= first) at = word;
  return (at ? "…" : "") + plain(text.slice(at, at + 200));
}

/** Notes with every word of the query, in their name or their text. */
export function searchPages(paths: Iterable<string>, query: string): Hit[] {
  const words = wordsOf(query);
  const out: Hit[] = [];
  for (const path of paths) {
    const text = pageText(path);
    if (hasWords(`${path}\n${text}`, words)) out.push({ path, snippet: excerpt(text, words) });
  }
  return out;
}

const plain = (md: string) =>
  md
    .replace(/!\[\[[^\]\n]*\]\]/g, "")
    .replace(/\[\[(?:[^\]|\n]*\|)?([^\]\n]*)\]\]/g, "$1")
    .replace(/^\s*[-*+] (?:\[[ xX]\] )?/gm, "")
    .replace(/[#>*`=]+/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** The start of a note, on one line. */
export const firstWords = (path: string): string => plain(pageText(path).replace(/^---\n[\s\S]*?\n---\n/, "").slice(0, 300));

// ---------- Links ----------

const tidy = (path: string) => {
  const out: string[] = [];
  for (const p of path.split("/")) p === ".." ? out.pop() : p && p !== "." && out.push(p);
  return out.join("/");
};

/** The file a link in the note `from` points to. Like in Obsidian, the name alone is enough. */
export function resolve(target: string, from: string): string | undefined {
  const t = target.replace(/#.*$/, "").trim();
  if (!t) return undefined;
  const near = folderOf(from);
  for (const place of [`${near}/${t}`, `${near}/${ATTACHMENTS}/${t}`, t, `${NOTES_FOLDER}/${t}`, `${PAPERS_FOLDER}/${t}`]) for (const p of [tidy(place), `${tidy(place)}.md`]) if (files.has(p)) return p;
  const end = `/${tidy(t).toLowerCase()}`;
  const matches = [...files.keys()].map((p) => [p, `/${p.toLowerCase()}`]).filter(([, p]) => p.endsWith(end) || p.endsWith(`${end}.md`)).map(([p]) => p);
  return matches.sort((a, b) => a.length - b.length)[0];
}

const links = (text: string) => [...text.matchAll(new RegExp(LINK.source, "g"))].map((m) => m[1]);

/** The notes with a link to this one. */
export function linkedFrom(path: string): string[] {
  const name = nameOf(path).toLowerCase();
  return [...files.keys()].filter((p) => p !== path && isNote(p) && links(pageText(p)).some((l) => l.toLowerCase().includes(name) && resolve(l, p) === path));
}

/** The text with its links to a renamed note following it. */
export function relink(text: string, from: string, old: string, now: string): string {
  return text.replace(new RegExp(LINK.source, "g"), (all, target: string, label?: string) => {
    if (resolve(target, from) !== old) return all;
    const heading = /#.*$/.exec(target)?.[0] ?? "";
    return `[[${nameOf(now)}${heading}${label ? `|${label}` : ""}]]`;
  });
}

// ---------- Images and other files ----------

export const isImage = (name: string): boolean => /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i.test(name.replace(/#.*$/, ""));

export const isDrawing = (name: string): boolean => /\.excalidraw(\.md)?$/i.test(name.replace(/#.*$/, ""));

const TYPES: Record<string, string> = { svg: "image/svg+xml", jpg: "image/jpeg", pdf: "application/pdf" };
const typeOf = (path: string) => {
  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  return TYPES[ext] ?? (isImage(path) ? `image/${ext}` : "application/octet-stream");
};

/** Files kept on this device, the last used at the end. */
const KEEP = 150;
const RECENT_KEY = "files:recent";
const urls = new Map<string, { modified: string; url: Promise<string> }>();

/** A link to a file's content, for this page only. */
export function fileUrl(target: string, from: string): Promise<string> {
  // Until the list is there: where the app and Obsidian put attachments.
  const path = resolve(target, from) ?? tidy(`${attachmentsOf(from)}/${target}${/\.excalidraw$/i.test(target) ? ".md" : ""}`);
  const modified = files.get(path)?.modified ?? "";
  const had = urls.get(path);
  if (had && had.modified === modified) return had.url;
  const content = isDrawing(path)
    ? import("./drawing").then((d) => d.picture(path))
    : readFile(path, modified).then((bytes) => new Blob([bytes as Uint8Array<ArrayBuffer>], { type: typeOf(path) }));
  const url = content.then((blob) => URL.createObjectURL(blob));
  urls.set(path, { modified, url });
  url.catch(() => urls.delete(path));
  return url;
}

/** A file changed: read it again, and draw it again where it is shown. */
export function forget(path: string): void {
  urls.delete(path);
  for (const img of document.querySelectorAll<HTMLImageElement>("img[data-file][src]")) {
    if (resolve(img.dataset.file!, img.closest<HTMLElement>("[data-note-path]")?.dataset.notePath ?? "") === path) img.removeAttribute("src");
  }
  fill();
}

/** Where the files of a note go. */
function attachmentsOf(notePath: string): string {
  const folder = folderOf(notePath);
  return nameOf(folder).toLowerCase() === ATTACHMENTS ? folder : `${folder}/${ATTACHMENTS}`;
}

async function readFile(path: string, modified: string): Promise<Uint8Array> {
  const key = `file:${path}`;
  const kept = await get<{ modified: string; bytes: Uint8Array }>(key);
  if (kept && kept.modified === modified) return kept.bytes;
  try {
    const bytes = await drive.downloadById(files.get(path)?.id || (await drive.getItem(path)).id);
    await keep(path, modified, bytes);
    return bytes;
  } catch (err) {
    if (kept) return kept.bytes;
    throw err;
  }
}

async function keep(path: string, modified: string, bytes: Uint8Array): Promise<void> {
  await set(`file:${path}`, { modified, bytes });
  const recent = ((await get<string[]>(RECENT_KEY)) ?? []).filter((p) => p !== path).concat(path);
  for (const old of recent.splice(0, Math.max(0, recent.length - KEEP))) await del(`file:${old}`);
  await set(RECENT_KEY, recent);
}

export const cleanName = (name: string): string => name.replace(/[\\/:*?"<>|#^[\]]+/g, " ").replace(/\s+/g, " ").replace(/^[. ]+|[. ]+$/g, "");

/** Put a file next to a note. Returns the text that shows it in the note. */
export async function attach(notePath: string, file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const d = new Date();
  const stamp = [d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join("");
  const ext = /\.[a-z0-9]+$/i.exec(file.name)?.[0] ?? (file.type.startsWith("image/") ? `.${file.type.slice(6).replace(/\+.*/, "")}` : "");
  // What the browser calls a pasted picture.
  const pasted = /^image\.\w+$/i.test(file.name) || !file.name;
  const base = pasted ? `Pasted image ${stamp}` : cleanName(file.name.slice(0, file.name.length - ext.length)) || `File ${stamp}`;
  const names = new Set([...files.keys()].map((p) => p.slice(p.lastIndexOf("/") + 1).toLowerCase()));
  for (let n = 0; ; n++) {
    const name = `${base}${n ? ` ${n}` : ""}${ext}`;
    // Links go by name, so it must be the only file with it.
    if (names.has(name.toLowerCase())) continue;
    const path = `${attachmentsOf(notePath)}/${name}`;
    try {
      const item = await drive.upload(path, bytes, "new");
      files.set(path, { id: item.id, modified: item.lastModifiedDateTime });
      await keep(path, item.lastModifiedDateTime, bytes);
      void keepIndex();
      return `${isImage(name) ? "!" : ""}[[${name}]]`;
    } catch (err) {
      if (!(err instanceof drive.ConflictError) || n > 50) throw err;
    }
  }
}

/** Notes and files whose name can be written after [[ */
export const linkable = (): { name: string; folder: string }[] =>
  [...files.keys()].filter((p) => !isPaperNote(p)).map((p) => ({ name: nameOf(p), folder: folderOf(p) }));

// ---------- Showing them ----------

/** Pictures are drawn with the name of their file; this gives them its content. */
let queued = false;
function fill(): void {
  queued = false;
  for (const img of document.querySelectorAll<HTMLImageElement>("img[data-file]:not([src], [data-lost])")) {
    const target = img.dataset.file!;
    const from = img.closest<HTMLElement>("[data-note-path]")?.dataset.notePath ?? "";
    img.dataset.lost = "";
    void fileUrl(target, from).then(
      (url) => {
        delete img.dataset.lost;
        img.src = url;
      },
      () => (img.alt = `Not found: ${target}`),
    );
  }
}

export function initPictures(): void {
  new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(fill);
  }).observe(document.body, { childList: true, subtree: true });
}

/** Pictures not found before may be in the list now. */
export function retryPictures(): void {
  document.querySelectorAll<HTMLElement>("img[data-lost]:not([src])").forEach((i) => delete i.dataset.lost);
  fill();
}
