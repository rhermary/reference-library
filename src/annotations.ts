// The kinds of annotations on a PDF besides highlights: typed notes, handwriting, and underlined or
// struck out text from other apps. They are saved as highlights with a `type`, so they are synced,
// moved and deleted like them.

import type { Highlight } from "./db";

/** One stroke: colour, width and the points x, y, x, y… in 1/10000 of the page's width (y too). */
export interface Stroke {
  c: string;
  w: number;
  p: number[];
}
export const UNIT = 10_000;

type Typed = Pick<Highlight, "type">;
/** Typed on the page: `comment` is the note, `text` the heading or line it is next to. */
export const isNote = (h: Typed) => h.type === "note";
/** Written by hand: the strokes are in `data`. */
export const isInk = (h: Typed) => h.type === "ink";
/** On words of the PDF: `text` is the passage. */
export const isMarkup = (h: Typed) => !isNote(h) && !isInk(h);

export function strokesOf(h: Pick<Highlight, "data">): Stroke[] {
  try {
    return h.data ? (JSON.parse(h.data) as Stroke[]) : [];
  } catch {
    return [];
  }
}

const round = (n: number) => Math.round(n * 10) / 10;

/** A smooth line through the points of a stroke, as an SVG path. */
export function pathOf(p: number[]): string {
  if (p.length < 4) return `M${p[0]} ${p[1]}l.1 0`;
  let d = `M${p[0]} ${p[1]}`;
  if (p.length === 4) return `${d}L${p[2]} ${p[3]}`;
  for (let i = 2; i < p.length - 2; i += 2) d += `Q${p[i]} ${p[i + 1]} ${round((p[i] + p[i + 2]) / 2)} ${round((p[i + 1] + p[i + 3]) / 2)}`;
  return `${d}L${p[p.length - 2]} ${p[p.length - 1]}`;
}

/** `<path>`s of strokes. Colours come from files too, so only plain ones are used. */
export const pathsHtml = (strokes: Stroke[]) =>
  strokes.map((s) => `<path d="${pathOf(s.p.map(Number))}" stroke="${/^(#[0-9a-f]{3,8}|rgb\([\d, ]+\))$/i.test(s.c) ? s.c : "#2e3440"}" stroke-width="${Number(s.w) || 20}"/>`).join("");

/** The box around strokes, in 1/10000 of the page's width. */
export function boxOf(strokes: Stroke[]): { x: number; y: number; w: number; h: number } {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { p, w } of strokes)
    for (let i = 0; i + 1 < p.length; i += 2) {
      x0 = Math.min(x0, p[i] - w / 2);
      x1 = Math.max(x1, p[i] + w / 2);
      y0 = Math.min(y0, p[i + 1] - w / 2);
      y1 = Math.max(y1, p[i + 1] + w / 2);
    }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** A small picture of handwriting, for lists. */
export function inkPicture(h: Pick<Highlight, "data">): string {
  const strokes = strokesOf(h);
  if (!strokes.length) return "";
  const b = boxOf(strokes);
  return `<svg class="ink-picture" viewBox="${b.x} ${b.y} ${b.w} ${b.h}" preserveAspectRatio="xMinYMid meet" aria-hidden="true">${pathsHtml(strokes)}</svg>`;
}

/** Leave out the points that a stroke doesn't need (Ramer, Douglas and Peucker). */
export function thin(p: number[], tolerance = 4): number[] {
  const n = p.length / 2;
  if (n < 3) return p.map(Math.round);
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const todo: [number, number][] = [[0, n - 1]];
  while (todo.length) {
    const [a, b] = todo.pop()!;
    const [ax, ay] = [p[2 * a], p[2 * a + 1]];
    const [dx, dy] = [p[2 * b] - ax, p[2 * b + 1] - ay];
    const length = Math.hypot(dx, dy);
    let far = tolerance;
    let at = -1;
    for (let i = a + 1; i < b; i++) {
      const [x, y] = [p[2 * i] - ax, p[2 * i + 1] - ay];
      const d = length ? Math.abs(x * dy - y * dx) / length : Math.hypot(x, y);
      if (d > far) [far, at] = [d, i];
    }
    if (at < 0) continue;
    keep[at] = 1;
    todo.push([a, at], [at, b]);
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(Math.round(p[2 * i]), Math.round(p[2 * i + 1]));
  return out;
}

/** The name of a note, or of a highlight with a comment, inside its Markdown file: `![[#^note-…]]` shows it in the text. The same on every device. */
export function anchorOf(id: string): string {
  let a = 5381;
  let b = 52711;
  for (const ch of id.replace(/^copy-/, "")) {
    a = (Math.imul(a, 33) ^ ch.codePointAt(0)!) >>> 0;
    b = (Math.imul(b, 31) + ch.codePointAt(0)!) >>> 0;
  }
  return `note-${a.toString(36)}${b.toString(36).slice(0, 3)}`;
}

/** Annotations stored in a PDF are known by their place, whatever the paper's citekey was. */
export const placeInFile = (id: string): string | null => /^pdf-.*-(\d+-(?:-?\d+-){3}-?\d+)$/.exec(id)?.[1] ?? null;
