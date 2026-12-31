// Paper notes: one Markdown file per paper, Papers/<citekey>.md in the app folder,
// compatible with the Obsidian Reference Linker plugin (same frontmatter, and an
// "## Annotations" section at the end that is rewritten from the highlights).

import { anchorOf, isInk, isNote } from "./annotations";
import { del, get, set } from "./cache";
import type { Shown } from "./carry";
import type { Article } from "./db";
import * as drive from "./drive";
import { shortVenue } from "./venues";

/** The free notes (see pages.ts). The notes of papers used to be directly in it, and are moved. */
export const NOTES_FOLDER = "Notes";
export const PAPERS_FOLDER = "Papers";
const ANNOTATIONS = "## Annotations";

export const notePath = (citekey: string) => `${PAPERS_FOLDER}/${citekey}.md`;
const oldPath = (citekey: string) => `${NOTES_FOLDER}/${citekey}.md`;
export const notePathOf = (a: Article) => a.note_path ?? notePath(a.citekey);

/** Notes being uploaded, by path: reading one waits for it, or it would get the version before. */
const saving = new Map<string, Promise<unknown>>();

/** Text of every note, by citekey, for search. Filled by syncNotes() and kept up to date on load/save. */
export const noteIndex = new Map<string, string>();
const keyOf = (path: string) => path.replace(/^.*\//, "").replace(/\.md$/, "");
const INDEX_KEY = "notes:index";

/**
 * Bring every note into this device's cache (only the ones that changed), so they
 * can be searched, also offline. Returns how many notes there are.
 */
export async function syncNotes(): Promise<number> {
  const cached = (await get<Record<string, { modified: string; text: string }>>(INDEX_KEY)) ?? {};
  for (const [path, v] of Object.entries(cached)) noteIndex.set(keyOf(path), v.text);
  let files: Awaited<ReturnType<typeof drive.listFolder>>;
  try {
    const [free, papers] = (await Promise.all([NOTES_FOLDER, PAPERS_FOLDER].map((f) => drive.listFolder(f)))).map((l) => l.filter((f) => f.name.endsWith(".md")));
    const placed = new Set(papers.map((f) => f.name));
    // With a file in both places, the one in Papers is the paper's note.
    const old = free.filter((f) => !placed.has(f.name));
    unmoved = new Set(old.map((f) => keyOf(f.name)));
    files = [...old, ...papers];
  } catch {
    return noteIndex.size;
  }
  const next: typeof cached = {};
  for (const f of files) {
    const old = cached[f.path];
    if (old && old.modified === f.lastModified) {
      next[f.path] = old;
      continue;
    }
    try {
      const text = new TextDecoder().decode(await drive.downloadById(f.id));
      next[f.path] = { modified: f.lastModified, text };
      noteIndex.set(keyOf(f.path), text);
    } catch {
      if (old) next[f.path] = old;
    }
  }
  await set(INDEX_KEY, next);
  return files.length;
}

export interface Note {
  path: string;
  text: string;
  /** eTag of the version on OneDrive this text is based on; "" for a new note. */
  eTag: string;
  /** Saved on this device only (offline, or using a local database file). */
  localOnly?: boolean;
  /** Written here and not uploaded yet. */
  pending?: boolean;
}

/** The frontmatter and heading of the plugin's template. */
export function newNote(a: Article): string {
  if (a.note_start !== undefined) return a.note_start;
  const year = a.year ?? "";
  return [
    "---",
    `title: ${a.title.replace(/:/g, "")}`,
    `authors: ${a.authors ?? ""}`,
    `year: ${year}`,
    `journal: ${shortVenue(a.venue)}`,
    `citeKey: ${a.citekey}`,
    "---",
    "",
    `# ${a.title}`,
    "",
    "",
  ].join("\n");
}

const cacheKey = (path: string) => `note:${path}`;

// ---------- From Notes/ to Papers/ ----------

/** Names of the files directly in Notes/ without a namesake in Papers/. Null until listed. */
let unmoved: Set<string> | null = null;
/** Notes opened where they were, because they couldn't be moved: left alone until the app is opened again. */
const held = new Set<string>();
const moving = new Map<string, Promise<boolean>>();

/** The citekeys that may still have their note in Notes/. */
export const unmovedNotes = (): string[] => [...(unmoved ?? [])].filter((k) => !held.has(k));

/** Move a paper's note to Papers/, with the copy kept on this device. False if it is still in Notes/. */
export function moveNote(citekey: string): Promise<boolean> {
  let move = moving.get(citekey);
  if (!move) {
    move = move1(citekey).finally(() => moving.delete(citekey));
    moving.set(citekey, move);
  }
  return move;
}

async function move1(citekey: string): Promise<boolean> {
  const old = oldPath(citekey);
  const now = notePath(citekey);
  await saving.get(old)?.catch(() => undefined);
  // Written offline: it is uploaded where it was first.
  if (await notePending(old)) return false;
  const kept = await get<Note>(cacheKey(old));
  try {
    const item = await drive.getItemOrNull(old);
    if (item && !(await drive.getItemOrNull(now))) {
      const moved = await drive.moveItem(item.id, PAPERS_FOLDER, `${citekey}.md`);
      if (kept && kept.eTag === item.eTag) await set(cacheKey(now), { path: now, text: kept.text, eTag: moved.eTag } satisfies Note);
      await del(cacheKey(old));
    }
    unmoved?.delete(citekey);
    return true;
  } catch {
    // Offline, the copy on this device tells where it was.
    return !(unmoved?.has(citekey) || (kept && !(await get(cacheKey(now)))));
  }
}

/** Where a paper's note is now. */
async function placeOf(a: Article): Promise<string> {
  if (a.note_path || (unmoved && !unmoved.has(a.citekey)) || (await moveNote(a.citekey))) return notePathOf(a);
  held.add(a.citekey);
  return oldPath(a.citekey);
}

/** Written on this device, and not uploaded yet. */
export const notePending = async (path: string): Promise<boolean> => !!(await get<Note>(cacheKey(path)))?.pending;

/** Load a note from OneDrive (or the local copy when offline). Returns a fresh one if none exists yet. */
export async function loadNote(a: Article): Promise<Note> {
  const path = await placeOf(a);
  await saving.get(path)?.catch(() => undefined);
  try {
    const item = await drive.getItemOrNull(path);
    // Not uploaded yet: opening the other version would lose it. Saving it finds out whether that one changed.
    const kept = await get<Note>(cacheKey(path));
    if (kept?.pending) return kept;
    if (!item) return { path, text: newNote(a), eTag: "" };
    if (kept && kept.eTag === item.eTag) return kept;
    const text = new TextDecoder().decode(await drive.downloadById(item.id));
    const note = { path, text, eTag: item.eTag };
    await set(cacheKey(path), note);
    noteIndex.set(a.citekey, text);
    return note;
  } catch {
    // Offline or not signed in: work on the copy kept on this device.
    const cached = await get<Note>(cacheKey(path));
    return { ...(cached ?? { path, text: newNote(a), eTag: "" }), localOnly: true };
  }
}

/**
 * Save a note. If it changed on OneDrive meanwhile (edited in Obsidian or on
 * another device), throws drive.ConflictError so the caller can ask what to do.
 */
export async function saveNote(note: Note, force = false): Promise<Note> {
  const upload = uploadNote(note, force);
  saving.set(note.path, upload);
  try {
    return await upload;
  } finally {
    if (saving.get(note.path) === upload) saving.delete(note.path);
  }
}

async function uploadNote(note: Note, force: boolean): Promise<Note> {
  // Other files may have the name of a paper's note.
  if (note.path.split("/").length === 2) noteIndex.set(keyOf(note.path), note.text);
  const bytes = new TextEncoder().encode(note.text);
  try {
    const item = await drive.upload(note.path, bytes, force ? undefined : note.eTag || "new");
    const saved = { path: note.path, text: note.text, eTag: item.eTag };
    await set(cacheKey(note.path), saved);
    return saved;
  } catch (err) {
    if (err instanceof drive.ConflictError) throw err;
    // Keep it on this device; it is uploaded at the next save that works.
    const local = { ...note, localOnly: true, pending: true };
    await set(cacheKey(note.path), local);
    return local;
  }
}

/** Keep a version that lost against a newer one in its own file, when nobody is there to choose. */
export async function saveCopy(note: Note): Promise<void> {
  const when = new Date().toISOString().slice(0, 16).replace(/[T:]/g, "-");
  await drive.upload(note.path.replace(/\.md$/, ` (copy ${when}).md`), new TextEncoder().encode(note.text));
}

/** Wait until what was written in a note is saved, also when several saves follow each other. */
async function settled(path: string): Promise<void> {
  do {
    await saving.get(path)?.catch(() => undefined);
    await new Promise((done) => setTimeout(done));
  } while (saving.has(path));
}

/** Read a note that was just left, once it is saved. null when there is none. Fails when offline. */
export async function readSaved(a: Article): Promise<Note | null> {
  await settled(notePathOf(a));
  let note = await loadNote(a);
  if (note.pending) note = await saveNote(note);
  if (note.localOnly) throw new Error("the note can't be read or saved now");
  return note.eTag ? note : null;
}

/** Move or rename the file of a note. Fails when the new name is taken. */
export async function moveNoteFile(from: string, to: string): Promise<void> {
  const item = await drive.getItemOrNull(from);
  if (!item) return;
  await drive.moveItem(item.id, to.slice(0, to.lastIndexOf("/")), to.slice(to.lastIndexOf("/") + 1));
  await del(cacheKey(from));
}

/** Delete a note, here and where the files are. */
export async function removeNote(path: string): Promise<void> {
  const item = await drive.getItemOrNull(path);
  if (item) await drive.removeItem(item.id);
  await del(cacheKey(path));
  if (path.split("/").length === 2) noteIndex.delete(keyOf(path));
}

/** The part of the note written by hand, i.e. everything before "## Annotations". */
export function body(text: string): string {
  const i = text.search(/^## Annotations\s*$/m);
  return i < 0 ? text : text.slice(0, i).replace(/\s+$/, "\n");
}

/** Rewrite the "## Annotations" section from the highlights (Obsidian ==highlight== syntax), keeping `rest` after them. */
export function withAnnotations(text: string, highlights: Shown[], rest = ""): string {
  const head = body(text).replace(/\s+$/, "");
  if (!highlights.length && !rest) return head + "\n";
  const lines = highlights.map((h) => {
    // Typed notes and handwriting have a place on the page instead of a passage.
    const where = `(p. ${h.page}${h.elsewhere ? `, ${h.elsewhere}` : ""})`;
    const anchor = (h as { anchor?: string }).anchor ?? anchorOf(h.id ?? "");
    if (isNote(h)) return `- 📝 ${h.comment.trim().replace(/\s*\n\s*/g, "<br>")} ${where} ^${anchor}`;
    if (isInk(h)) return `- ✏️ ${h.comment.trim().replace(/\s*\n\s*/g, "<br>") || "Handwriting"} ${where}`;
    const quote = h.text.replace(/\s+/g, " ").trim();
    const said = h.comment.trim();
    // Its name comes last, so that it can be shown in the text too. Code and formulas end on a line of their own.
    const comment = said ? `\n    ${said.replace(/\n/g, "\n    ")}${/(```|\$\$)$/.test(said) ? "\n    " : " "}^${anchor}` : "";
    return `- ==${quote}== ${where}${comment}`;
  });
  if (rest) lines.push(lines.length ? `\n${rest}` : rest);
  return `${head}\n\n${ANNOTATIONS}\n\n${lines.join("\n")}\n`;
}

export interface NoteAnnotation {
  text: string;
  page: number;
  comment: string;
  /** The version of the PDF it is in, when that isn't the main one. */
  elsewhere?: string;
  type?: "note" | "ink";
  /** The name of a note, or of a highlight with a comment, in the file. */
  anchor?: string;
}

const PLACED = /^- (📝|✏️) (.*) \(p\. (\d+)(?:, ([^)]+))?\)(?: \^([\w-]+))?$/u;

/**
 * Read the "## Annotations" section back. `rest` is whatever is not in the format
 * written by withAnnotations(), e.g. added by hand, so that it can be kept.
 */
export function parseAnnotations(text: string): { items: NoteAnnotation[]; rest: string } {
  const i = text.search(/^## Annotations\s*$/m);
  const items: NoteAnnotation[] = [];
  const rest: string[] = [];
  let current: NoteAnnotation | null = null;
  for (const line of i < 0 ? [] : text.slice(i).split("\n").slice(1)) {
    const m = /^- ==(.*)== \(p\. (\d+)(?:, ([^)]+))?\)$/.exec(line);
    const p = PLACED.exec(line);
    if (m) items.push((current = { text: m[1], page: Number(m[2]), comment: "", elsewhere: m[3] }));
    else if (p) {
      const ink = p[1] !== "📝";
      const comment = ink && p[2] === "Handwriting" ? "" : p[2].replace(/<br>/g, "\n");
      items.push({ type: ink ? "ink" : "note", text: "", page: Number(p[3]), comment, elsewhere: p[4], anchor: p[5] });
      current = null;
    }
    else if (current && line.startsWith("    ")) {
      const named = /^(.*?) ?\^(note-\w+)$/.exec(line.slice(4));
      if (named) current.anchor = named[2];
      const said = named ? named[1] : line.slice(4);
      if (said || !named) current.comment += (current.comment ? "\n" : "") + said;
    }
    else {
      if (line.trim()) current = null;
      rest.push(line);
    }
  }
  return { items, rest: rest.join("\n").trim() };
}
