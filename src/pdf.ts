// Storing and opening PDFs in OneDrive: PDFs/<VENUE>-<YEAR>/<citekey>.pdf

import { commit, pdfRoot, today } from "./app";
import type { Article } from "./db";
import { pdfFolderFor } from "./lookup";
import * as drive from "./onedrive";

export function pdfPathFor(a: Pick<Article, "citekey" | "venue" | "year">): string {
  return `${pdfFolderFor(a.venue, a.year, pdfRoot())}/${a.citekey}.pdf`;
}

/** Upload a PDF for a paper and record where it is. */
export async function attachPdf(
  a: Pick<Article, "citekey" | "title" | "venue" | "year">,
  bytes: Uint8Array,
): Promise<string> {
  const path = pdfPathFor(a);
  await drive.upload(path, bytes);
  await commit({ kind: "pdf", citekey: a.citekey, title: a.title, path, date: today() });
  return path;
}

/**
 * Open a PDF stored in OneDrive. The window is opened right away, before any
 * network call, because iOS blocks windows opened later than the tap.
 */
export async function openPdf(path: string): Promise<void> {
  const win = window.open("about:blank", "_blank");
  try {
    const item = await drive.getItem(path);
    if (win) win.location.href = item.webUrl;
    else window.location.href = item.webUrl;
  } catch (err) {
    win?.close();
    alertError(`Could not open the PDF (${path}): ${(err as Error).message}`);
  }
}

function alertError(msg: string) {
  const el = document.getElementById("status");
  if (el) el.textContent = msg;
}
