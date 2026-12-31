// Finds a passage of one PDF in another version of the same paper, so highlights
// can be copied from a preprint to the official PDF.
//
// Versions differ in line breaks, hyphens, columns and small edits, so passages are
// compared by their letters and digits only. A passage is found when most of it is
// there in the same order, helped by the text around it. When in doubt it is not
// found: a missing highlight is listed for the user, a misplaced one is not noticed.

import type { PDFDocumentProxy } from "pdfjs-dist";
import type { Highlight } from "./db";

export type Rect = Highlight["rects"][number];
/** Positions in DocText.raw, end not included. */
export type Range = [start: number, end: number];

/** A piece of text as pdf.js gives it: at most a line. Its box is in fractions of the page. */
interface Item {
  start: number;
  str: string;
  page: number;
  x: number;
  y: number;
  w: number;
  h: number;
  font: string;
}

const letters = (s: string) => s.normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
export const normText = letters;

const measure = document.createElement("canvas").getContext("2d")!;
const widths = new Map<string, number>();
function charWidth(font: string, c: string): number {
  const key = `${font} ${c}`;
  let w = widths.get(key);
  if (w === undefined) {
    measure.font = `50px ${font}`;
    widths.set(key, (w = measure.measureText(c).width));
  }
  return w;
}

/** The left edge of each character, and the right edge of the last one. */
function edges(it: Item): number[] {
  const out = [0];
  for (const c of it.str) for (let i = 0; i < c.length; i++) out.push(out[out.length - 1] + (i ? 0 : charWidth(it.font, c)));
  const total = out[out.length - 1] || 1;
  return out.map((x) => it.x + (x / total) * it.w);
}

export class DocText {
  raw = "";
  /** Letters and digits of raw, and where each one is in it. */
  norm = "";
  private at: number[] = [];
  private items: Item[] = [];

  static async read(doc: PDFDocumentProxy): Promise<DocText> {
    const t = new DocText();
    const raw: string[] = [];
    let length = 0;
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const vp = page.getViewport({ scale: 1 });
      const [a, b, c, d, e, f] = vp.transform as number[];
      const { items, styles } = await page.getTextContent();
      for (const i of items) {
        if (!("str" in i)) continue;
        const [ta, tb, tc, td, te, tf] = i.transform as number[];
        const right = [a * ta + c * tb, b * ta + d * tb];
        // Rotated text is the arXiv stamp in the margin, or part of a figure.
        if (i.str && Math.abs(right[1]) <= Math.abs(right[0]) * 0.1) {
          const height = Math.hypot(a * tc + c * td, b * tc + d * td);
          const style = styles[i.fontName];
          const ascent = style?.ascent || (style?.descent ? 1 + style.descent : 0.8);
          t.items.push({
            start: length,
            str: i.str,
            page: n,
            x: (a * te + c * tf + e) / vp.width,
            y: (b * te + d * tf + f - height * ascent) / vp.height,
            w: i.width / vp.width,
            h: height / vp.height,
            font: style?.fontFamily || "sans-serif",
          });
          raw.push(i.str);
          length += i.str.length;
        }
        if (i.hasEOL) {
          raw.push("\n");
          length++;
        }
      }
      raw.push("\n");
      length++;
    }
    t.raw = raw.join("");
    const norm: string[] = [];
    let pos = 0;
    for (const ch of t.raw) {
      for (const l of letters(ch)) {
        norm.push(l);
        // One entry per UTF-16 unit, as in the joined string.
        for (let i = 0; i < l.length; i++) t.at.push(pos);
      }
      pos += ch.length;
    }
    t.norm = norm.join("");
    return t;
  }

  /** The characters under these rectangles, with whole words at the ends. */
  under(page: number, rects: Rect[]): Range[] {
    const hit: Range[] = [];
    for (const it of this.items) {
      if (it.page !== page || !it.str.trim()) continue;
      const middle = it.y + it.h / 2;
      const lines = rects.filter((r) => middle >= r.y && middle <= r.y + r.h && r.x < it.x + it.w && r.x + r.w > it.x);
      if (!lines.length) continue;
      const x = edges(it);
      let from = -1;
      let to = -1;
      for (let i = 0; i < it.str.length; i++) {
        const c = (x[i] + x[i + 1]) / 2;
        if (!lines.some((r) => c >= r.x && c <= r.x + r.w)) continue;
        if (from < 0) from = i;
        to = i + 1;
      }
      if (from < 0) continue;
      // Characters are placed to within one or two: a word cut near its end is a whole one.
      const word = (i: number) => /[\p{L}\p{N}]/u.test(it.str[i] ?? "");
      for (let n = 0; n < 2 && word(from) && word(from - 1); n++) from--;
      if (word(from) && word(from - 1)) while (word(from) && word(from - 1)) from++;
      for (let n = 0; n < 2 && word(to) && word(to - 1); n++) to++;
      if (word(to) && word(to - 1)) while (to > from && word(to - 1)) to--;
      if (to > from) hit.push([it.start + from, it.start + to]);
    }
    return this.join(hit);
  }

  /** Join ranges with nothing to read between them. */
  private join(ranges: Range[]): Range[] {
    const out: Range[] = [];
    for (const [s, e] of [...ranges].sort((a, b) => a[0] - b[0])) {
      const last = out[out.length - 1];
      if (last && !letters(this.raw.slice(last[1], s))) last[1] = Math.max(last[1], e);
      else out.push([s, e]);
    }
    return out;
  }

  /** The text of ranges, with words cut at the end of a line put back together. */
  text(ranges: Range[]): string {
    return ranges
      .map(([s, e]) => this.raw.slice(s, e))
      .join(" ")
      .replace(/(\p{L})-\s*\n\s*(\p{Ll})/gu, "$1$2")
      .replace(/\s+/g, " ")
      .trim();
  }

  /** Where ranges are on the pages. */
  places(ranges: Range[]): { page: number; rects: Rect[]; ranges: Range[] }[] {
    const pages = new Map<number, { page: number; rects: Rect[]; ranges: Range[] }>();
    for (const it of this.items) {
      for (const [s, e] of ranges) {
        const from = Math.max(s, it.start) - it.start;
        const to = Math.min(e, it.start + it.str.length) - it.start;
        if (to <= from || (it.w > 0.03 && !it.str.slice(from, to).trim())) continue;
        const x = edges(it);
        const p = pages.get(it.page) ?? { page: it.page, rects: [], ranges: [] };
        p.rects.push({ x: x[from], y: it.y, w: x[to] - x[from], h: it.h });
        p.ranges.push([it.start + from, it.start + to]);
        pages.set(it.page, p);
      }
    }
    return [...pages.values()].map((p) => ({ page: p.page, rects: mergeRects(p.rects), ranges: this.join(p.ranges) }));
  }

  /** Positions in norm of a range of raw. */
  private toNorm([s, e]: Range): Range {
    const find = (x: number) => {
      let lo = 0;
      let hi = this.at.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (this.at[mid] < x) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };
    return [find(s), find(e)];
  }

  /** A passage to look for in another version, with the text around it. */
  passage(ranges: Range[]): Passage {
    const parts = ranges.map((r) => this.toNorm(r)).filter(([s, e]) => e > s);
    if (!parts.length) return { before: "", text: "", after: "" };
    const text = parts.map(([s, e]) => this.norm.slice(s, e)).join("");
    return {
      before: this.norm.slice(Math.max(0, parts[0][0] - CONTEXT), parts[0][0]),
      text,
      after: this.norm.slice(parts[parts.length - 1][1], parts[parts.length - 1][1] + CONTEXT),
    };
  }

  /** Where a passage is in this document, or null when it isn't there. */
  find({ before, text, after }: Passage): Range[] | null {
    if (!text) return null;
    const context = before.length + after.length;
    const whole = before + text + after;
    const chain = align(whole, this.norm);
    const from = before.length;
    const inside = clip(chain, from, from + text.length);
    // Words that are common in the paper only count when what is around them agrees.
    const around = size(chain) - size(inside);
    const agrees = context >= CONTEXT && around >= context * 0.4;
    if (size(inside) >= text.length * ENOUGH && (agrees || text.length >= LONG)) return this.toRaw(inside);
    // Moved to another place of the paper.
    if (text.length >= LONG) {
      const alone = align(text, this.norm);
      if (size(alone) >= text.length * ENOUGH) return this.toRaw(alone);
      return null;
    }
    // Nothing is known about what was around it.
    const first = !context && text.length >= 12 ? this.norm.indexOf(text) : -1;
    if (first < 0 || this.norm.indexOf(text, first + 1) >= 0) return null;
    return this.toRaw([{ q: 0, t: first, len: text.length }]);
  }

  private toRaw(blocks: Block[]): Range[] {
    const out: Range[] = [];
    let end = -Infinity;
    for (const b of blocks) {
      const s = this.at[b.t];
      const e = this.at[b.t + b.len - 1] + 1;
      // A few changed words are part of the passage; a page header or a figure in the middle of it isn't.
      if (out.length && b.t - end <= SMALL_GAP) out[out.length - 1][1] = e;
      else out.push([s, e]);
      end = b.t + b.len;
    }
    // Letters that happen to be the same between two real parts.
    const parts = out.filter(([s, e]) => out.length === 1 || letters(this.raw.slice(s, e)).length >= 2 * SEED);
    return parts.map(([s, e]) => {
      const word = (i: number) => /[\p{L}\p{N}]/u.test(this.raw[i] ?? "");
      while (word(s) && word(s - 1)) s--;
      while (word(e) && word(e - 1)) e++;
      while (/[.)%”]/.test(this.raw[e] ?? "")) e++;
      return [s, e];
    });
  }
}

export interface Passage {
  before: string;
  text: string;
  after: string;
}

/** Letters taken on each side of a passage. */
const CONTEXT = 120;
/** Part of a passage that must be found. */
const ENOUGH = 0.7;
/** Passages with this many letters are recognised without what is around them. */
const LONG = 40;
/** Same letters in a row needed to compare two places. */
const SEED = 8;
/** Between two parts of a passage: a figure or footnote may come in the way. */
const MAX_GAP = 3000;
const SMALL_GAP = 60;

/** The same `len` letters at `q` in the passage and at `t` in the document. */
interface Block {
  q: number;
  t: number;
  len: number;
}

const size = (blocks: Block[]) => blocks.reduce((n, b) => n + b.len, 0);

function clip(blocks: Block[], from: number, to: number): Block[] {
  return blocks.flatMap((b) => {
    const cut = Math.max(0, from - b.q);
    const len = Math.min(b.q + b.len, to) - b.q - cut;
    return len > 0 ? [{ q: b.q + cut, t: b.t + cut, len }] : [];
  });
}

/** The best series of common parts of a passage and a document, in the same order in both. */
function align(query: string, target: string): Block[] {
  const seeds = new Map<string, number[]>();
  for (let q = 0; q + SEED <= query.length; q++) {
    const s = query.slice(q, q + SEED);
    seeds.set(s, [...(seeds.get(s) ?? []), q]);
  }
  const blocks: Block[] = [];
  /** By diagonal: where its last block ends in the target. */
  const seen = new Map<number, number>();
  for (let t = 0; t + SEED <= target.length; t++) {
    for (const q of seeds.get(target.slice(t, t + SEED)) ?? []) {
      if ((seen.get(t - q) ?? -1) > t) continue;
      let len = SEED;
      while (q + len < query.length && t + len < target.length && query[q + len] === target[t + len]) len++;
      seen.set(t - q, t + len);
      blocks.push({ q, t, len });
    }
  }
  // Blocks are sorted by t. Score of the best series ending with each one.
  const score: number[] = [];
  const from: number[] = [];
  let best = -1;
  let start = 0;
  blocks.forEach((b, i) => {
    score[i] = b.len;
    from[i] = -1;
    while (blocks[start].t + query.length + MAX_GAP < b.t) start++;
    for (let j = start; j < i; j++) {
      const p = blocks[j];
      if (p.q >= b.q || p.t >= b.t) continue;
      const overlap = Math.max(0, p.q + p.len - b.q, p.t + p.len - b.t);
      const gap = b.t - p.t - p.len;
      if (overlap >= b.len || gap > MAX_GAP) continue;
      const skipped = Math.abs(b.t - b.q - (p.t - p.q));
      const s = score[j] + b.len - overlap - Math.min(12, 1 + skipped * 0.02);
      if (s > score[i]) {
        score[i] = s;
        from[i] = j;
      }
    }
    if (best < 0 || score[i] > score[best]) best = i;
  });
  const chain: Block[] = [];
  for (let i = best; i >= 0; i = from[i]) chain.unshift({ ...blocks[i] });
  for (let i = 1; i < chain.length; i++) {
    const p = chain[i - 1];
    const b = chain[i];
    const overlap = Math.max(0, p.q + p.len - b.q, p.t + p.len - b.t);
    b.q += overlap;
    b.t += overlap;
    b.len -= overlap;
  }
  return chain;
}

/** Whether two texts are the same but for small differences. */
export function sameText(a: string, b: string): boolean {
  if (!a || !b) return false;
  if (a === b) return true;
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  if (short.length < long.length * 0.6) return false;
  return long.includes(short) || size(align(short, long)) >= long.length * 0.6;
}

/** Letters that two sets of ranges have in common, as a part of the longest one. */
export function overlap(a: Range[], b: Range[]): number {
  const total = (r: Range[]) => r.reduce((n, [s, e]) => n + e - s, 0);
  let common = 0;
  for (const [s, e] of a) for (const [s2, e2] of b) common += Math.max(0, Math.min(e, e2) - Math.max(s, s2));
  return common / Math.max(1, total(a), total(b));
}

/** Merge the many small rects of a line into one per line. */
export function mergeRects(rects: Rect[]): Rect[] {
  // Italics and formulas sit a little higher or lower than the words next to them.
  const lines: Rect[][] = [];
  for (const r of [...rects].sort((a, b) => a.y - b.y)) {
    const line = lines.find(([f]) => Math.min(f.y + f.h, r.y + r.h) - Math.max(f.y, r.y) > 0.5 * Math.min(f.h, r.h));
    if (line) line.push(r);
    else lines.push([r]);
  }
  return lines.flatMap((line) => {
    const out: Rect[] = [];
    for (const r of line.sort((a, b) => a.x - b.x)) {
      const last = out[out.length - 1];
      if (last && r.x <= last.x + last.w + 0.01) {
        const right = Math.max(last.x + last.w, r.x + r.w);
        const bottom = Math.max(last.y + last.h, r.y + r.h);
        last.y = Math.min(last.y, r.y);
        last.h = bottom - last.y;
        last.w = right - last.x;
      } else out.push({ ...r });
    }
    return out;
  });
}
