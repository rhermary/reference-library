// PDFs waiting to be added to the library. They are stored in PDFs/_Scratch, so
// they can also be dropped there from Finder or the OneDrive app, and are moved to
// PDFs/<VENUE>-<YEAR>/<citekey>.pdf once their paper is known.
//
// Folders in _Scratch are topics: PDFs kept together because they might be useful.
// They stay there until the user adds them. The paper then gets the topic as a tag,
// so it is still listed under the topic after its PDF has moved.

import { commit, lib, pdfRoot, today } from "./app";
import { splitList, type Article } from "./db";
import * as drive from "./drive";
import { moveExtras, pdfPathFor, sourceToCheck } from "./pdf";
import { classifyPdf, type PdfSource } from "./pdfsource";

export type ScratchFile = Awaited<ReturnType<typeof drive.listFolder>>[number];

export const scratchFolder = () => `${pdfRoot()}/_Scratch`;

/** The topic a waiting PDF is in, "" when it is directly in _Scratch. */
export function topicOf(path: string): string {
  const inside = path.slice(scratchFolder().length + 1);
  return inside.includes("/") ? inside.slice(0, inside.indexOf("/")) : "";
}

const topicFolder = (topic: string) => (topic ? `${scratchFolder()}/${topic}` : scratchFolder());

/** Characters OneDrive refuses in names. */
const cleanName = (name: string) => name.replace(/["*:<>?/\\|]+/g, " ").replace(/^[\s.~]+|[\s.]+$/g, "");

export const listTopics = () => drive.listFolders(scratchFolder());

/** Make a folder for a topic. Returns its name, which may differ from what was typed. */
export async function createTopic(name: string): Promise<string> {
  const topic = cleanName(name).replace(/\s+/g, " ").slice(0, 80).trim();
  if (!topic) throw new Error("this name can't be used for a folder");
  await drive.createFolder(topicFolder(topic));
  return topic;
}

/** The tag for a topic. Tags are stored separated by commas. */
export const topicTag = (topic: string) => topic.replace(/[,;]+/g, " ").replace(/\s+/g, " ").trim();

/** Tag a paper with the topic its PDF was in. */
export async function tagWithTopic(a: Pick<Article, "citekey" | "title">, topic: string): Promise<void> {
  const tag = topicTag(topic);
  const tags = splitList(lib().get(a.citekey, a.title)?.tags ?? "");
  if (!tag || tags.some((t) => t.toLowerCase() === tag.toLowerCase())) return;
  await commit({ kind: "tags", citekey: a.citekey, title: a.title, tags: [...tags, tag] });
}

const isTaken = (err: unknown) => err instanceof drive.ConflictError || String((err as Error).message).includes("(409)");

export async function listScratch(): Promise<ScratchFile[]> {
  return (await drive.listFolder(scratchFolder(), 3)).filter((f) => /\.pdf$/i.test(f.name));
}

const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Whether two stored files are the same. Only downloads them when their sizes are equal. */
export async function sameFile(path: string, other: drive.DriveItem): Promise<boolean> {
  const item = await drive.getItem(path);
  if (item.size !== other.size) return false;
  return sameBytes(await drive.downloadById(item.id), await drive.downloadById(other.id));
}

/** Store a new PDF. Never replaces one that is waiting: another file with the same name gets a number. */
export async function addToScratch(name: string, bytes: Uint8Array, topic = ""): Promise<ScratchFile> {
  const base = cleanName(name.replace(/\.pdf$/i, "")).slice(0, 150) || "paper";
  for (let n = 1; n < 100; n++) {
    const file = `${base}${n > 1 ? ` (${n})` : ""}.pdf`;
    const path = `${topicFolder(topic)}/${file}`;
    let item: drive.DriveItem;
    try {
      item = await drive.upload(path, bytes, "new");
    } catch (err) {
      if (!isTaken(err)) throw err;
      item = await drive.getItem(path);
      // Dropped twice: keep the one that is there.
      if (item.size !== bytes.length || !sameBytes(await drive.downloadById(item.id), bytes)) continue;
    }
    return { id: item.id, name: file, path, webUrl: item.webUrl, lastModified: item.lastModifiedDateTime };
  }
  throw new Error(`There are too many files called ${base}.pdf in _Scratch`);
}

/** Move a waiting PDF to another topic, "" for none. A name that is taken there gets a number. */
export async function moveToTopic(file: ScratchFile, topic: string): Promise<ScratchFile> {
  const base = file.name.replace(/\.pdf$/i, "");
  for (let n = 1; ; n++) {
    const name = n > 1 ? `${base} (${n}).pdf` : file.name;
    try {
      const item = await drive.moveItem(file.id, topicFolder(topic), name);
      return { id: item.id, name, path: `${topicFolder(topic)}/${name}`, webUrl: item.webUrl, lastModified: item.lastModifiedDateTime };
    } catch (err) {
      if (!isTaken(err) || n === 50) throw err;
    }
  }
}

/** The PDF a paper already has, if the file is really there. */
export async function currentPdf(a: Article): Promise<(drive.DriveItem & { path: string }) | null> {
  for (const path of new Set([a.pdf_path, pdfPathFor(a)])) {
    const item = path && (await drive.getItemOrNull(path));
    if (item) return { ...item, path };
  }
  return null;
}

const split = (path: string) => [path.slice(0, path.lastIndexOf("/")), path.slice(path.lastIndexOf("/") + 1)] as const;

const record = (a: Article, path: string, source: PdfSource) =>
  commit({ kind: "pdf", citekey: a.citekey, title: a.title, path, date: today(), ...sourceToCheck(source) });

/** Make a waiting PDF the paper's PDF. Fails with (409) when there is one already. */
export async function fileAs(file: Pick<ScratchFile, "id">, a: Article, source: PdfSource): Promise<void> {
  const path = pdfPathFor(a);
  await drive.moveItem(file.id, ...split(path));
  await record(a, path, source);
}

/** Store a file as an extra copy, <citekey>.<source>.pdf, like tools/organise_pdfs.py. */
async function moveAsExtra(id: string, a: Article, folder: string, kind: string): Promise<drive.DriveItem> {
  for (let n = 1; ; n++) {
    try {
      return await drive.moveItem(id, folder, `${a.citekey}.${kind}${n > 1 ? `.${n}` : ""}.pdf`);
    } catch (err) {
      if (!isTaken(err) || n === 50) throw err;
    }
  }
}

/** Keep the paper's PDF, and this one next to it as an extra copy. */
export async function keepBoth(file: ScratchFile, a: Article, current: { path: string }, source: PdfSource): Promise<void> {
  await moveAsExtra(file.id, a, split(current.path)[0], source.kind);
  // The database may not have known about the PDF that was there.
  if (a.pdf_path !== current.path) await commit({ kind: "pdf", citekey: a.citekey, title: a.title, path: current.path, date: today() });
}

/** The user says that an extra copy is the official PDF: it becomes the paper's PDF, and the previous one an extra copy. */
export async function makeOfficial(a: Article, file: ScratchFile): Promise<void> {
  const current = { ...(await drive.getItem(a.pdf_path!)), path: a.pdf_path! };
  await replaceCurrent(file, a, current, { kind: "official", detail: "" });
  await commit({ kind: "pdfsource", citekey: a.citekey, title: a.title, source: "official", detail: "confirmed by hand" });
}

/** Make this the paper's PDF, and keep the previous one next to it as an extra copy. */
export async function replaceCurrent(
  file: ScratchFile,
  a: Article,
  current: drive.DriveItem & { path: string },
  source: PdfSource,
): Promise<void> {
  const [folder, name] = split(current.path);
  let kind = a.pdf_source ?? "tocheck";
  if (kind === "tocheck") kind = (await classifyPdf(await drive.downloadById(current.id))).kind;
  // Next to the new one, which goes to the folder of the paper's venue.
  const target = split(pdfPathFor(a))[0];
  const moved = await moveAsExtra(current.id, a, target, kind);
  try {
    await fileAs(file, a, source);
  } catch (err) {
    await drive.moveItem(moved.id, folder, name);
    throw err;
  }
  await moveExtras(a.citekey, folder, target);
}
