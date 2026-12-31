// The notes and highlights of PDFs in Scratch. Such a PDF opens in the reader like a paper, although it isn't one
// yet: its note is Papers/_Scratch/<topic>/<name of the PDF>.md, and its highlights are kept under scratch:<id>.
// Both follow the PDF when it is moved, and become the paper's when it is added to the library.

import { commit, lib } from "./app";
import type { Article } from "./db";
import * as drive from "./drive";
import { PAPERS_FOLDER, body, loadNote, moveNoteFile, parseAnnotations, readSaved, removeNote, saveNote, withAnnotations } from "./notes";
import { popupHooks } from "./notepopup";
import type { Shown } from "./notepanel";
import { pageRemoved, pageSaved, pageText } from "./pages";
import { scratchFolder, type ScratchFile } from "./scratch";

const FOLDER = `${PAPERS_FOLDER}/_Scratch`;
const KEY = "scratch:";

type Pdf = Pick<ScratchFile, "id" | "path">;

export const isScratchKey = (citekey = ""): boolean => citekey.startsWith(KEY);
export const isScratchNote = (path: string): boolean => path.startsWith(`${FOLDER}/`) && /\.md$/i.test(path) && !/\.excalidraw\.md$/i.test(path) && !/\/attachments\//i.test(path);

export const scratchNotePath = (pdf: string): string => `${FOLDER}/${pdf.slice(scratchFolder().length + 1).replace(/\.pdf$/i, "")}.md`;
/** The PDF that had this name when the note was made. */
const pdfOf = (note: string) => `${scratchFolder()}/${note.slice(FOLDER.length + 1).replace(/\.md$/i, "")}.pdf`;

/** A PDF of Scratch as a paper, for the reader. */
export function asScratchPaper(file: Pdf, title: string): Article {
  return {
    citekey: KEY + file.id,
    title,
    authors: null,
    venue: null,
    year: null,
    read: 0,
    link: null,
    pdf_link: null,
    tags: null,
    filename: null,
    pdf_path: file.path,
    pdf_source: null,
    pdf_source_detail: null,
    projects: null,
    note_path: scratchNotePath(file.path),
    // In OneDrive a file keeps its id: the note finds its PDF again if that is renamed there.
    note_start: `---\ntitle: ${title.replace(/:/g, "")}\n${file.id === file.path ? "" : `scratch: ${file.id}\n`}---\n\n# ${title}\n\n\n`,
  };
}

/** What was deleted or changed of the annotations stored in the PDF is known by an id with its key. */
async function rekeyInFile(from: string, to: string): Promise<void> {
  if (from === to) return;
  for (const start of [`pdf-${from}-`, `copy-pdf-${from}-`])
    for (const id of lib().deletedUnder(start)) await commit({ kind: "highlight-delete", id: start.replace(from, () => to) + id.slice(start.length) });
}

/** The highlights belong to a key and a title: both can change. */
export async function rekeyHighlights(from: string, to: Pick<Article, "citekey" | "title">): Promise<void> {
  for (const h of lib().highlightsUnder(from))
    if (h.citekey !== to.citekey || h.title !== to.title) await commit({ kind: "highlight", highlight: { ...h, citekey: to.citekey, title: to.title } });
  await rekeyInFile(from, to.citekey);
}

/** What is written in the note of a PDF, without its heading and highlights. */
export const scratchText = (pdf: string): string => written(pageText(scratchNotePath(pdf)));
const written = (text: string) => body(text).replace(/^---\n[\s\S]*?\n---\n/, "").replace(/^\s*# .*(\n|$)/, "").trim();

export const hasNotes = (file: Pdf): boolean => !!scratchText(file.path) || lib().highlightsUnder(KEY + file.id).length > 0;

/** Notes being moved: they are not looked for meanwhile. */
let busy = 0;

/** The PDF was moved or renamed: its note and highlights follow. */
export async function followPdf(from: Pdf, to: Pdf): Promise<void> {
  busy++;
  try {
    if (from.id !== to.id) {
      for (const h of lib().highlightsUnder(KEY + from.id)) await commit({ kind: "highlight", highlight: { ...h, citekey: KEY + to.id } });
      await rekeyInFile(KEY + from.id, KEY + to.id);
    }
    const [old, now] = [scratchNotePath(from.path), scratchNotePath(to.path)];
    if (old === now) return;
    const note = await readSaved(asScratchPaper(from, ""));
    if (!note) return;
    await moveNoteFile(old, now);
    pageRemoved(old);
    pageSaved(now, note.text);
  } finally {
    busy--;
  }
}

/** The PDF each note without one belonged to, by path and date of the note. */
const owners = new Map<string, string>();

/** Find the PDFs that were moved or renamed outside the app, and give them their note back. */
export async function findNotes(pdfs: ScratchFile[]): Promise<void> {
  if (busy) return;
  const notes = (await drive.listFolder(FOLDER, 4)).filter((f) => isScratchNote(f.path));
  const there = new Set(notes.map((n) => n.path));
  const named = new Set(pdfs.map((f) => scratchNotePath(f.path)));
  const without = pdfs.filter((f) => !there.has(scratchNotePath(f.path)));
  for (const n of notes) {
    if (named.has(n.path) || !without.length) continue;
    const seen = `${n.path} ${n.lastModified}`;
    if (!owners.has(seen)) owners.set(seen, /^---\n[\s\S]*?^scratch: (.+)$[\s\S]*?^---$/m.exec(new TextDecoder().decode(await drive.downloadById(n.id)))?.[1].trim() ?? "");
    const id = owners.get(seen)!;
    const from = pdfOf(n.path);
    // In a folder of this computer a PDF has no id: only its name can tell.
    const same = id ? without.filter((f) => f.id === id) : without.filter((f) => f.id === f.path && f.name.toLowerCase() === from.slice(from.lastIndexOf("/") + 1).toLowerCase());
    if (same.length !== 1 || busy) continue;
    await followPdf({ id: id || from, path: from }, same[0]);
    without.splice(without.indexOf(same[0]), 1);
  }
}

/** The PDF is now this paper's: so are its note and its highlights. A note the paper has already is kept, with this one below. */
export async function giveNotes(file: Pdf, a: Article): Promise<void> {
  busy++;
  try {
    const from = asScratchPaper(file, "");
    await rekeyHighlights(from.citekey, a);
    const note = await readSaved(from);
    if (!note) return;
    // The paper may be open.
    await popupHooks.before();
    const text = written(note.text);
    const added = parseAnnotations(note.text);
    if (text || added.items.length || added.rest) {
      const theirs = await loadNote(a);
      const had = parseAnnotations(theirs.text);
      const isNew = !theirs.eTag && !theirs.pending && !a.note_path;
      // Below what is there, headings are made smaller: they are part of this section.
      const part = !text ? "" : isNew ? text : `### Notes from Scratch\n\n${text.replace(/^(#{1,3}) /gm, "###$1 ")}`;
      const all = withAnnotations(
        `${body(theirs.text).trimEnd()}\n\n${part}`,
        [...had.items, ...added.items] as unknown as Shown[],
        [had.rest, added.rest].filter(Boolean).join("\n\n"),
      );
      const saved = await saveNote({ ...theirs, text: all });
      if (saved.localOnly) throw new Error("the paper's note can't be saved now");
      if (a.note_path) pageSaved(saved.path, all);
    }
    await removeNote(from.note_path!);
    pageRemoved(from.note_path!);
    popupHooks.after();
  } finally {
    busy--;
  }
}

/** The PDF is deleted. */
export async function dropNotes(file: Pdf): Promise<void> {
  const a = asScratchPaper(file, "");
  for (const h of lib().highlightsUnder(a.citekey)) await commit({ kind: "highlight-delete", id: h.id });
  await removeNote(a.note_path!);
  pageRemoved(a.note_path!);
}
