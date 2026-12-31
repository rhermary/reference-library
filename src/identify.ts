// Works out which paper a PDF is: reads its first page, then looks the paper up
// in the library and, if it isn't there, online (see lookup.ts).

import { lib } from "./app";
import { normTitle, splitList, type Article } from "./db";
import { lookup, queryFromFileName, type Candidate } from "./lookup";
import { classifyText, withPdf, type PdfSource } from "./pdfsource";

/** What the first page says about the paper. */
export interface PageOne {
  /** The biggest text at the top of the page, or "" when there is none. */
  title: string;
  /** The title in the file's properties: often missing or wrong. */
  metaTitle: string;
  arxiv: string;
  doi: string;
  /** Text above the abstract, letters and digits only. */
  head: string;
  /** All text of the page, letters and digits only. */
  text: string;
  source: PdfSource;
}

const EMPTY: PageOne = { title: "", metaTitle: "", arxiv: "", doi: "", head: "", text: "", source: { kind: "unknown", detail: "unreadable" } };

/** Titles shorter than this (letters and digits) are too common to look for inside a page. */
const MIN_TITLE = 20;

interface Piece {
  str: string;
  x: number;
  y: number;
  width: number;
  size: number;
}

/** The title is the biggest text in the top part of the page, over one or more lines. */
function findTitle(pieces: Piece[], pageHeight: number): string {
  const lines: { y: number; size: number; pieces: Piece[] }[] = [];
  for (const p of pieces) {
    if (p.y < pageHeight * 0.4) continue;
    const line = lines.find((l) => Math.abs(l.y - p.y) < 2);
    if (line) {
      line.pieces.push(p);
      // Small capitals mix two sizes on a line: the bigger one counts.
      line.size = Math.max(line.size, p.size);
    } else lines.push({ y: p.y, size: p.size, pieces: [p] });
  }
  const texts = lines
    .sort((a, b) => b.y - a.y)
    .map((l) => {
      let text = "";
      let end = -Infinity;
      for (const p of l.pieces.sort((a, b) => a.x - b.x)) {
        if (text && p.x - end > p.size * 0.15 && !text.endsWith(" ")) text += " ";
        text += p.str;
        end = p.x + p.width;
      }
      return { ...l, text: text.replace(/\s+/g, " ").trim() };
    })
    .filter((l) => l.text);

  for (const size of [...new Set(texts.map((l) => l.size))].sort((a, b) => b - a)) {
    const first = texts.findIndex((l) => Math.abs(l.size - size) < size * 0.06);
    let title = "";
    let last = texts[first].y;
    for (const l of texts.slice(first)) {
      if (Math.abs(l.size - size) >= size * 0.06 || last - l.y > size * 2.5) break;
      title += ` ${l.text}`;
      last = l.y;
    }
    title = title.trim();
    // Skip logos, journal names and page decorations.
    if (/\s/.test(title) && normTitle(title).length >= 10) return title.slice(0, 300);
  }
  return "";
}

export async function readPageOne(bytes: Uint8Array): Promise<PageOne> {
  try {
    return await withPdf(bytes, async (doc) => {
      const page = await doc.getPage(1);
      const { height } = page.getViewport({ scale: 1 });
      const { items } = await page.getTextContent();
      const pieces: Piece[] = [];
      for (const i of items) {
        if (!("str" in i) || !i.str.trim()) continue;
        const [a, b, c, d, x, y] = i.transform as number[];
        // Rotated text is the arXiv stamp in the margin.
        if (Math.abs(b) > Math.abs(a)) continue;
        pieces.push({ str: i.str, x, y, width: i.width, size: Math.round(Math.hypot(c, d) * 10) / 10 });
      }
      const text = items.map((i) => ("str" in i ? i.str : "")).join(" ").replace(/\s+/g, " ");
      const abstract = text.search(/\babstract\b/i);
      const info = (await doc.getMetadata().catch(() => null))?.info as { Title?: string } | undefined;
      return {
        title: findTitle(pieces, height),
        metaTitle: info?.Title?.trim() ?? "",
        arxiv: text.match(/arXiv:\s?(\d{4}\.\d{4,5})/)?.[1] ?? "",
        doi: text.match(/\b(10\.\d{4,9}\/[^\s"<>]+)/)?.[1].replace(/[.,;)\]]+$/, "") ?? "",
        head: normTitle(text.slice(0, abstract > 0 ? Math.min(abstract, 1500) : 1500)),
        text: normTitle(text),
        source: classifyText(text),
      };
    });
  } catch {
    return EMPTY;
  }
}

/** Whether the page shows this title. */
function onPage(page: PageOne, title: string): boolean {
  const t = normTitle(title);
  if (!t) return false;
  return t === normTitle(page.title) || (t.length >= MIN_TITLE && page.head.includes(t) && !partOfLongerTitle(page, t));
}

/**
 * Which of these papers the PDF is, by the title on page 1, then by the authors when
 * papers have the same title (e.g. a workshop and a conference version). Several when
 * page 1 fits them equally well, none when it doesn't say.
 */
export async function whichPaper(bytes: Uint8Array, papers: Article[]): Promise<Article[]> {
  const page = await readPageOne(bytes);
  const titles = (a: Article) => normTitle(a.title);
  const shown = papers.filter((a) => titles(a) && (titles(a) === normTitle(page.title) || page.head.includes(titles(a))));
  const longest = Math.max(...shown.map((a) => titles(a).length));
  const best = shown.filter((a) => titles(a).length === longest);
  if (best.length < 2) return best;
  // All of a paper's authors are on its page 1. If that holds for two papers, the one with more
  // authors is right: the other's are only some of the names.
  const fit = best.map((a) => {
    const names = splitList(a.authors).map(normTitle).filter(Boolean);
    const found = names.filter((n) => page.text.includes(n)).length;
    return { a, share: found / (names.length || 1), found };
  });
  const share = Math.max(...fit.map((f) => f.share));
  const top = fit.filter((f) => f.share === share);
  const found = Math.max(...top.map((f) => f.found));
  return top.filter((f) => f.found === found).map((f) => f.a);
}

export type Verdict =
  /** The title is on page 1, or nearly. */
  | "same"
  /** Another title but the same authors: probably an earlier version. */
  | "retitled"
  | "other"
  /** Scanned or damaged: page 1 has no text to compare. */
  | "unreadable";

/** Whether a PDF is this paper, judging by its first page. */
export function isPaper(page: PageOne, a: Pick<Article, "title" | "authors">): Verdict {
  if (page.text.length < 100) return "unreadable";
  const title = normTitle(a.title);
  if (title && ((title.length >= MIN_TITLE ? page.text : page.head).includes(title) || title === normTitle(page.title))) return "same";
  // Formulas, ligatures and line breaks can spoil a word or two of the title.
  const words = (s: string) => [...new Set(s.split(/[^\p{L}\p{N}]+/u).map(normTitle).filter((w) => w.length >= 4))];
  const share = (list: string[], text: string) => list.filter((w) => text.includes(w)).length / (list.length || 1);
  const wanted = words(a.title);
  if (wanted.length >= 3 && share(wanted, page.head) >= 0.8) return "same";
  const names = splitList(a.authors).map((n) => normTitle(n.trim().split(/\s+/).pop() ?? "")).filter((n) => n.length >= 3);
  // Short names such as Li or Xu are in any text, so they don't count.
  const full = splitList(a.authors).map(normTitle).filter((n) => n.length >= 6);
  if ((full.length && share(full, page.text) >= 0.5) || (names.some((n) => n.length >= 5) && names.length > 1 && share(names, page.text) >= 0.8)) return "retitled";
  return "other";
}

/** "Attention is all you need" inside "Attention is all you need in speech separation" is another paper. */
function partOfLongerTitle(page: PageOne, title: string): boolean {
  const own = normTitle(page.title);
  return own.includes(title) && own.length > title.length * 1.1;
}

export interface Lookup {
  /** Best first. */
  candidates: Candidate[];
  /** The title of the first candidate is on the page. */
  sure: boolean;
}

/** Look the paper up online: by arXiv id, DOI, then title, until the answer matches the page. */
export async function findOnline(page: PageOne, fileName: string): Promise<Lookup> {
  const words = (s: string) => s.replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const metaTitle = /\s/.test(page.metaTitle) && !/\.(tex|dvi|docx?)$|^microsoft word/i.test(page.metaTitle) ? words(page.metaTitle) : "";
  const queries = [page.arxiv, page.doi, words(page.title), metaTitle];
  // File names are often meaningless, so only when the page has no title.
  if (!page.title) queries.push(queryFromFileName(fileName));
  const others: Candidate[] = [];
  for (const q of [...new Set(queries)].filter((s) => s.length >= 6)) {
    const hits = await lookup(q).catch(() => []);
    const sure = hits.filter((c) => c.authors.length && c.year && onPage(page, c.title));
    if (sure.length) return { candidates: [...sure, ...hits.filter((c) => !sure.includes(c))], sure: true };
    others.push(...hits.slice(0, 4));
  }
  return { candidates: others.slice(0, 6), sure: false };
}

export interface Match {
  article: Article;
  /** Not sure: ask whether it is the same paper. */
  sure: boolean;
  /** Other entries of the library with the same title, e.g. the arXiv version. */
  others: Article[];
}

export const articleKey = (a: Pick<Article, "citekey" | "title">) => `${a.citekey}\n${a.title}`;

/**
 * Find the paper in the library. `candidate` is what the online lookup found, if it
 * was sure or picked by hand; `rejected` holds papers the user said are not this one.
 */
export function findInLibrary(page: PageOne, fileName: string, candidate: Candidate | null, rejected: Set<string>): Match | null {
  const library = lib();
  const ok = (list: Article[]) => list.filter((a) => !rejected.has(articleKey(a)));
  const result = (list: Article[], sure: boolean): Match | null => {
    if (!list.length) return null;
    // Of several versions, take the one the lookup found, else one still without a PDF.
    const article =
      (candidate && list.find((a) => a.year === candidate.year && normTitle(a.venue ?? "") === normTitle(candidate.venue))) ||
      list.find((a) => !a.pdf_path) ||
      list[0];
    return { article, sure, others: list.filter((a) => a !== article) };
  };

  // A file named after its citekey, unless the page clearly has another title.
  const named = ok(library.byFileName(fileName.replace(/\.pdf$/i, "")));
  if (named.length && (!page.head || named.some((a) => onPage(page, a.title)))) return result(named, true);

  const titles = [candidate?.title, page.title].map((t) => normTitle(t ?? "")).filter((t) => t.length >= 10);
  const same = ok(library.byNormTitle(titles));
  if (same.length) return result(same, true);

  // The title can change between arXiv and the conference, the link doesn't.
  const link = page.arxiv || candidate?.doi;
  const linked = link ? ok(library.byLink(link)) : [];
  if (linked.length) return result(linked, true);

  const inside = ok(library.titlesInside(page.head, MIN_TITLE));
  if (inside.length) {
    const sure = !candidate && !partOfLongerTitle(page, normTitle(inside[0].title));
    if (sure) return result(inside, true);
  }
  const close = ok(library.similarTitles(candidate?.title || page.title));
  return result(close, false) ?? result(named, false);
}
