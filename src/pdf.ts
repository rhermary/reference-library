// Storing and opening PDFs in OneDrive: PDFs/<VENUE>-<YEAR>/<citekey>.pdf

import { commit, pdfRoot, today } from "./app";
import type { Article } from "./db";
import { pdfFolderFor } from "./lookup";
import * as drive from "./onedrive";
import { classifyPdf } from "./pdfsource";

export function pdfPathFor(a: Pick<Article, "citekey" | "venue" | "year">): string {
  return `${pdfFolderFor(a.venue, a.year, pdfRoot())}/${a.citekey}.pdf`;
}

/** Upload a PDF for a paper and record where it is. */
export async function attachPdf(
  a: Pick<Article, "citekey" | "title" | "venue" | "year">,
  bytes: Uint8Array,
): Promise<string> {
  const path = pdfPathFor(a);
  const source = await classifyPdf(bytes);
  await drive.upload(path, bytes);
  // PDFs that don't come from a venue crawl are confirmed by hand; page 1 only suggests a source.
  const detail = `looks like: ${source.kind}${source.detail ? ` (${source.detail})` : ""}`;
  await commit({ kind: "pdf", citekey: a.citekey, title: a.title, path, date: today(), source: "tocheck", detail });
  return path;
}
