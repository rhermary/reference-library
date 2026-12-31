// Storing and opening PDFs in OneDrive: PDFs/<VENUE>-<YEAR>/<letter>/<citekey>.pdf

import { commit, pdfRoot, today } from "./app";
import type { Article } from "./db";
import { pdfFolderFor } from "./lookup";
import * as drive from "./drive";
import { classifyPdf, type PdfSource, type SourceKind } from "./pdfsource";

export function pdfPathFor(a: Pick<Article, "citekey" | "venue" | "year">): string {
  return `${pdfFolderFor(a, pdfRoot())}/${a.citekey}.pdf`;
}

/** PDFs that don't come from a venue crawl are confirmed by hand; page 1 only suggests a source. */
export function sourceToCheck(source: PdfSource): { source: string; detail: string } {
  return { source: "tocheck", detail: `looks like: ${source.kind}${source.detail ? ` (${source.detail})` : ""}` };
}

/** Upload a PDF for a paper and record where it is. */
export async function attachPdf(
  a: Pick<Article, "citekey" | "title" | "venue" | "year">,
  bytes: Uint8Array,
): Promise<string> {
  const path = pdfPathFor(a);
  const source = await classifyPdf(bytes);
  await drive.upload(path, bytes);
  await commit({ kind: "pdf", citekey: a.citekey, title: a.title, path, date: today(), ...sourceToCheck(source) });
  return path;
}

/** Move a paper's PDF, and its extra copies, to the folder of its venue and year. Returns the new path, or null if it was there already. */
export async function refilePdf(a: Article): Promise<string | null> {
  const target = pdfPathFor(a);
  if (!a.pdf_path || a.pdf_path === target) return null;
  const from = a.pdf_path.slice(0, a.pdf_path.lastIndexOf("/"));
  const to = target.slice(0, target.lastIndexOf("/"));
  const pdf = await drive.getItem(a.pdf_path);
  await drive.moveItem(pdf.id, to, `${a.citekey}.pdf`);
  await commit({ kind: "pdf", citekey: a.citekey, title: a.title, path: target, date: today() });
  await moveExtras(a.citekey, from, to);
  return target;
}

/** Bring the extra copies of a paper to the folder its main PDF is in now. */
export async function moveExtras(citekey: string, from: string, to: string): Promise<void> {
  if (from === to) return;
  for (const f of await drive.listFolder(from)) if (extraKind(citekey, f.name)) await drive.moveItem(f.id, to, f.name);
}

/** The source of an extra copy of a paper, <citekey>.<source>[.n].pdf; null when the file isn't one. */
export function extraKind(citekey: string, fileName: string): SourceKind | null {
  const name = fileName.toLowerCase();
  const start = `${citekey}.`.toLowerCase();
  const m = name.startsWith(start) && /^(official|arxiv|submission|unknown|tocheck)(\.\d+)?\.pdf$/.exec(name.slice(start.length));
  return m ? (m[1] as SourceKind) : null;
}

/** Where the paper's main PDF is from: as recorded, or what its first page suggests while that isn't confirmed. */
export function mainKind(a: Pick<Article, "pdf_source" | "pdf_source_detail">): SourceKind {
  if (a.pdf_source && a.pdf_source !== "tocheck") return a.pdf_source as SourceKind;
  return (/^looks like: (official|arxiv|submission)\b/.exec(a.pdf_source_detail ?? "")?.[1] as SourceKind) ?? "tocheck";
}

/** One of the PDFs of a paper. */
export interface Version {
  /** Shown to the user, and different for each version of a paper. */
  label: string;
  path: string;
  kind: SourceKind;
  /** The file, for extra copies. */
  file?: Awaited<ReturnType<typeof drive.listFolder>>[number];
}

const VERSION_NAMES: Record<SourceKind, string> = {
  official: "official version",
  arxiv: "arXiv version",
  submission: "preprint",
  unknown: "other version",
  tocheck: "other version",
};

/** The PDF recorded for a paper. */
export function mainVersion(a: Article): Version {
  const kind = mainKind(a);
  return { label: kind === "unknown" || kind === "tocheck" ? "main version" : VERSION_NAMES[kind], path: a.pdf_path!, kind };
}

/** The PDFs of a paper, the one to open first: the official one, or else the main one. */
export async function listVersions(a: Article): Promise<Version[]> {
  const main = mainVersion(a);
  const list: Version[] = [main];
  const files = (await drive.listFolder(main.path.slice(0, main.path.lastIndexOf("/")))).sort((x, y) => x.name.localeCompare(y.name, undefined, { numeric: true }));
  for (const file of files) {
    const kind = file.path === main.path ? null : extraKind(a.citekey, file.name);
    if (!kind) continue;
    let label = VERSION_NAMES[kind];
    for (let n = 2; list.some((v) => v.label === label); n++) label = `${VERSION_NAMES[kind]} ${n}`;
    list.push({ label, path: file.path, kind, file });
  }
  const official = list.findIndex((v) => v.kind === "official");
  if (official > 0) list.unshift(...list.splice(official, 1));
  return list;
}
