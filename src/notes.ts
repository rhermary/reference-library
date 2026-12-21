// Paper notes: one Markdown file per paper, Notes/<citekey>.md in the app folder,
// compatible with the Obsidian Reference Linker plugin (same frontmatter, and an
// "## Annotations" section at the end that is rewritten from the highlights).

import { get, set } from "idb-keyval";
import type { Article, Highlight } from "./db";
import * as drive from "./onedrive";
import { shortVenue } from "./venues";

export const NOTES_FOLDER = "Notes";
const ANNOTATIONS = "## Annotations";

export const notePath = (citekey: string) => `${NOTES_FOLDER}/${citekey}.md`;

export interface Note {
  path: string;
  text: string;
  /** eTag of the version on OneDrive this text is based on; "" for a new note. */
  eTag: string;
  /** Saved on this device only (offline, or using a local database file). */
  localOnly?: boolean;
}

/** The frontmatter and heading of the plugin's template. */
export function newNote(a: Article): string {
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

/** Load a note from OneDrive (or the local copy when offline). Returns a fresh one if none exists yet. */
export async function loadNote(a: Article): Promise<Note> {
  const path = notePath(a.citekey);
  try {
    const item = await drive.getItemOrNull(path);
    if (!item) return { path, text: newNote(a), eTag: "" };
    const cached = await get<Note>(cacheKey(path));
    if (cached && cached.eTag === item.eTag) return cached;
    const text = new TextDecoder().decode(await drive.downloadById(item.id));
    const note = { path, text, eTag: item.eTag };
    await set(cacheKey(path), note);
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
  const bytes = new TextEncoder().encode(note.text);
  try {
    const item = await drive.upload(note.path, bytes, force || !note.eTag ? undefined : note.eTag);
    const saved = { path: note.path, text: note.text, eTag: item.eTag };
    await set(cacheKey(note.path), saved);
    return saved;
  } catch (err) {
    if (err instanceof drive.ConflictError) throw err;
    // Keep it on this device; it is uploaded at the next save that works.
    const local = { ...note, localOnly: true };
    await set(cacheKey(note.path), local);
    return local;
  }
}

/** The part of the note written by hand, i.e. everything before "## Annotations". */
export function body(text: string): string {
  const i = text.search(/^## Annotations\s*$/m);
  return i < 0 ? text : text.slice(0, i).replace(/\s+$/, "\n");
}

/** Rewrite the "## Annotations" section from the highlights (Obsidian ==highlight== syntax). */
export function withAnnotations(text: string, highlights: Highlight[]): string {
  const head = body(text).replace(/\s+$/, "");
  if (!highlights.length) return head + "\n";
  const lines = highlights.map((h) => {
    const quote = h.text.replace(/\s+/g, " ").trim();
    const comment = h.comment.trim() ? `\n    ${h.comment.trim().replace(/\n/g, "\n    ")}` : "";
    return `- ==${quote}== (p. ${h.page})${comment}`;
  });
  return `${head}\n\n${ANNOTATIONS}\n\n${lines.join("\n")}\n`;
}
