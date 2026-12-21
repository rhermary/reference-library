// Where a PDF comes from (official proceedings, arXiv, a submission…), read from
// the text of its first page. Rules: shared/pdf-sources.json.

import data from "../shared/pdf-sources.json";

export type SourceKind = "official" | "arxiv" | "submission" | "unknown" | "tocheck";

export interface PdfSource {
  kind: SourceKind;
  detail: string;
}

type Rule = [string, string, string];
const compile = (rules: Rule[]) => rules.map(([p, f, label]) => ({ re: new RegExp(p, f), label }));
const OFFICIAL = compile(data.official as Rule[]);
const SUBMISSION = compile(data.submission as Rule[]);
const ARXIV = new RegExp(data.arxiv);

function firstMatch(rules: { re: RegExp; label: string }[], text: string): string | null {
  for (const { re, label } of rules) {
    const m = text.match(re);
    if (m) return label.replace(/\{(\d)\}/g, (_, i) => m[Number(i)] ?? "").replace(/\s+/g, " ").trim();
  }
  return null;
}

export function classifyText(pageOneText: string): PdfSource {
  const text = pageOneText.replace(/\s+/g, " ");
  const official = firstMatch(OFFICIAL, text);
  const arxiv = text.match(ARXIV);
  if (arxiv) {
    const id = `arXiv ${arxiv[1]}${arxiv[2] ?? ""}`;
    return { kind: "arxiv", detail: official ? `${id}, text of ${official}` : id };
  }
  if (official) return { kind: "official", detail: official };
  const submission = firstMatch(SUBMISSION, text);
  if (submission) return { kind: "submission", detail: submission };
  return { kind: "unknown", detail: "" };
}

export const SOURCE_LABELS: Record<SourceKind, string> = {
  official: "Official",
  arxiv: "arXiv",
  submission: "Preprint / submission",
  unknown: "Unknown source",
  tocheck: "To check",
};

/** Read page 1 of a PDF with pdf.js (loaded on demand) and classify it. */
export async function classifyPdf(bytes: Uint8Array): Promise<PdfSource> {
  const pdfjs = await import("pdfjs-dist");
  const { default: workerUrl } = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  const task = pdfjs.getDocument({ data: bytes.slice() });
  try {
    const doc = await task.promise;
    const page = await doc.getPage(1);
    const content = await page.getTextContent();
    const text = content.items.map((i) => ("str" in i ? i.str : "")).join(" ");
    return classifyText(text);
  } catch {
    return { kind: "unknown", detail: "unreadable" };
  } finally {
    void task.destroy();
  }
}
