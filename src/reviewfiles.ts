// Papers to review: their files, and the review itself. Submissions are confidential,
// so nothing here sends a title anywhere but to the app's own folder.

import { commit, lib } from "./app";
import type { Article, Review } from "./db";
import * as drive from "./drive";
import { readPageOne } from "./identify";
import { body, loadNote, removeNote } from "./notes";
import { withPdf } from "./pdfsource";
import { acronym, shortVenue } from "./venues";

/** Reviews/<VENUE>-<YEAR>/<number>.pdf, with the review next to it in <number>.md. */
export const REVIEWS_FOLDER = "Reviews";

/** Not included when a review is copied. */
const PRIVATE = "## Private notes";

/** What can be read on the first page. Nothing is looked up online. */
export interface Submission {
  title: string;
  venue: string;
  year: number;
  number: string;
}

export async function readSubmission(bytes: Uint8Array, fileName: string): Promise<Submission> {
  const { title } = await readPageOne(bytes);
  const text = await withPdf(bytes, async (doc) => {
    const { items } = await (await doc.getPage(1)).getTextContent();
    return items.map((i) => ("str" in i ? i.str : "")).join(" ").replace(/\s+/g, " ");
  }).catch(() => "");
  // "CVPR 2027 Submission #1234", "Under review as a conference paper at ICLR 2027"
  const where = text.match(/\b([A-Z][A-Za-z]{2,9}) ?(20\d\d) (?:Paper )?Submission\b/) ?? text.match(/under review as a conference paper at ([A-Z][A-Za-z]{2,9}) ?(20\d\d)/i);
  const number =
    text.match(/\b(?:Submission|Paper) ?(?:(?:ID|No\.?|Number) ?[#:]? ?|# ?)(\d{1,6})\b/i)?.[1] ??
    // OpenReview and CMT name downloads "1234_title.pdf" or "1234.pdf".
    fileName.match(/^(?:paper|submission)?[ _-]?(\d{1,6})(?=[_. -])(?!\.\d)/i)?.[1] ??
    "";
  return { title, venue: where?.[1] ?? "", year: Number(where?.[2] ?? 0), number };
}

const clean = (s: string) => s.replace(/[\\/:*?"<>|#%\s]+/g, "-").replace(/^[-.]+|[-.]+$/g, "");

/** A name for the files of a new paper that no other one has. */
function chooseBase(r: Pick<Review, "venue" | "year" | "number" | "title">): string {
  const start = `${REVIEWS_FOLDER}/${clean(acronym(r.venue)) || "Others"}-${r.year}/${clean(r.number) || clean(r.title).slice(0, 60) || "paper"}`;
  const taken = new Set(lib().reviews().map((x) => x.base.toLowerCase()));
  let base = start;
  for (let n = 2; taken.has(base.toLowerCase()); n++) base = `${start}-${n}`;
  return base;
}

export async function addReview(r: Omit<Review, "id" | "base" | "pdf" | "added" | "status">, pdf: Uint8Array | null): Promise<void> {
  const wanted = chooseBase(r);
  let base = wanted;
  // A file nobody recorded may be there: never write over it.
  for (let n = 2; pdf; n++) {
    try {
      await drive.upload(`${base}.pdf`, pdf, "new");
      break;
    } catch (err) {
      if (!(err instanceof drive.ConflictError || String((err as Error).message).includes("(409)")) || n > 20) throw err;
      base = `${wanted}-${n}`;
    }
  }
  await commit({ kind: "review", review: { ...r, id: crypto.randomUUID(), status: "todo", base, pdf: !!pdf, added: new Date().toISOString() } });
}

export async function updateReview(old: Review, changes: Partial<Review>, pdf?: Uint8Array): Promise<void> {
  if (pdf) await drive.upload(`${old.base}.pdf`, pdf);
  const review = { ...old, ...changes, pdf: old.pdf || !!pdf };
  // Highlights belong to a citekey and a title.
  if (review.title !== old.title)
    for (const h of lib().highlights(keyOf(old), old.title)) await commit({ kind: "highlight", highlight: { ...h, title: review.title } });
  await commit({ kind: "review", review });
}

/** Delete the paper with its PDF, review and highlights. The files go first, so it stays listed if that fails. */
export async function deleteReview(r: Review): Promise<void> {
  await (await import("./viewer")).removePdf(`${r.base}.pdf`);
  await removeNote(`${r.base}.md`);
  for (const h of lib().highlights(keyOf(r), r.title)) await commit({ kind: "highlight-delete", id: h.id });
  await commit({ kind: "review-delete", id: r.id });
}

const keyOf = (r: Review) => `review:${r.id}`;

/** The review as a paper, for the reader. */
export function asPaper(r: Review): Article {
  return {
    citekey: keyOf(r),
    title: r.title,
    authors: null,
    venue: r.venue,
    year: r.year,
    read: 0,
    link: r.link || null,
    pdf_link: null,
    tags: null,
    filename: null,
    pdf_path: r.pdf ? `${r.base}.pdf` : null,
    pdf_source: null,
    pdf_source_detail: null,
    projects: null,
    note_path: `${r.base}.md`,
    note_start: `---
title: ${r.title.replace(/:/g, "")}
conference: ${shortVenue(r.venue)} ${r.year}
submission: ${r.number}
---

# ${r.title}

## Summary


## Strengths


## Weaknesses


## Questions for the authors


## Rating and confidence


${PRIVATE}

`,
  };
}

/** The text to paste in the conference's form: no frontmatter, title, private notes or highlights. */
export function reviewText(note: string): string {
  const text = body(note)
    .replace(/^---\n[\s\S]*?\n---\n/, "")
    .replace(/^\s*# .*\n/, "");
  const from = text.search(/^## Private notes\s*$/m);
  let kept = text;
  if (from >= 0) {
    // Sections added below the private one are part of the review.
    const rest = text.slice(from + PRIVATE.length);
    const next = rest.search(/^#{1,2} /m);
    kept = text.slice(0, from) + (next < 0 ? "" : rest.slice(next));
  }
  // Citations are stored as [[citekey|Kim et al., 2023]].
  return kept.replace(/\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/g, "$1").trim() + "\n";
}

export async function loadReview(r: Review): Promise<string> {
  const note = await loadNote(asPaper(r));
  if (!note.eTag && !note.localOnly) throw new Error("you haven't written this review yet");
  return reviewText(note.text);
}
