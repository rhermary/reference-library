// Storing and opening PDFs in OneDrive: PDFs/<VENUE>-<YEAR>/<letter>/<citekey>.pdf

import { commit, pdfRoot, today } from "./app";
import type { Article } from "./db";
import { pdfFolderFor } from "./lookup";
import * as drive from "./drive";
import { classifyPdf, type PdfSource } from "./pdfsource";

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
  // Extra copies are named <citekey>.<source>[.n].pdf.
  const start = `${a.citekey}.`.toLowerCase();
  for (const f of await drive.listFolder(from)) {
    const name = f.name.toLowerCase();
    if (f.path !== target && name.startsWith(start) && /^(official|arxiv|submission|unknown|tocheck)(\.\d+)?\.pdf$/.test(name.slice(start.length))) {
      await drive.moveItem(f.id, to, f.name);
    }
  }
  return target;
}
