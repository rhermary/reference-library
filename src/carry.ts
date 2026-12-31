// A paper can have several PDFs, e.g. the preprint that was read first and the official
// one. Highlights made on the others are copied to the PDF that opens first, at the
// same passage. The originals and their files are left as they are.
//
// An annotation stored in a PDF that is changed or deleted in the app is saved like one made
// in the app, under the id it was read with. That one is then shown instead of the file's.
//
// The copy of highlight X is called copy-X, so a highlight is copied once, whichever
// device does it, and not again after the copy was deleted. In lists and notes a copy
// stands for its original (Library.paperHighlights).

import type { PDFDocumentProxy } from "pdfjs-dist";
import { isMarkup, placeInFile, thin, UNIT, type Stroke } from "./annotations";
import { commit, lib, today } from "./app";
import type { Article, Highlight } from "./db";
import { nearby } from "./nearby";
import { DocText, normText, overlap, sameText, type Passage, type Range } from "./passages";

export type Shown = Highlight & {
  /** Stored in the PDF file, by Adobe, Preview… */
  fromPdf?: boolean;
  /** Its id in the file, once that was read: it can then be changed. */
  annot?: string;
  /** Of notes: the file shows it on the page itself. */
  drawn?: boolean;
  /** It isn't in the version that opens first: the name of the one it is in. */
  elsewhere?: string;
};

/** What was read from one PDF of a paper. */
export interface VersionText {
  fingerprint: string;
  /** null when there was no reason to read it. */
  text: DocText | null;
  highlights: Shown[];
  /** Shapes, stamps…: the app only shows them on the page. */
  drawings: { count: number; page: number };
}

export const copyId = (id: string) => (id.startsWith("copy-") ? id : `copy-${id}`);
export const REMOVED = "version that was removed";

const DRAWINGS = new Set(["Ink", "Square", "Circle", "Line", "Polygon", "PolyLine", "Stamp"]);
const MARKUP: Record<string, Highlight["type"]> = { Highlight: null, Underline: "underline", Squiggly: "underline", StrikeOut: "strikeout" };

/** What to save of an annotation of the file when it is changed in the app. */
export function adopted(h: Shown): Highlight {
  const { fromPdf: _f, elsewhere: _e, annot: _a, drawn: _d, ...own } = h;
  return own;
}

/** Those stored in a file that weren't changed or deleted in the app. */
export function untouched(a: Article, found: Shown[]): Shown[] {
  const mine = new Set(lib().highlights(a.citekey, a.title).map((h) => placeInFile(h.id)));
  return found.filter((h) => !mine.has(placeInFile(h.id)) && !lib().highlightDeleted(h.id));
}

/** Read the annotations stored in a PDF, and its text if it has any or if `needText` says so. */
export async function readVersion(doc: PDFDocumentProxy, a: Article, needText: (fingerprint: string) => boolean): Promise<VersionText> {
  const fingerprint = doc.fingerprints[0] ?? "";
  const found: Shown[] = [];
  const drawings = { count: 0, page: 0 };
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const vp = page.getViewport({ scale: 1 });
    /** A box between two corners given in the PDF's units. */
    const box = (x0: number, y0: number, x1: number, y1: number) => {
      const [ax, ay] = vp.convertToViewportPoint(x0, y1);
      const [bx, by] = vp.convertToViewportPoint(x1, y0);
      return { x: Math.min(ax, bx) / vp.width, y: Math.min(ay, by) / vp.height, w: Math.abs(bx - ax) / vp.width, h: Math.abs(by - ay) / vp.height };
    };
    for (const annot of (await page.getAnnotations()) as any[]) {
      // Hidden ones, and answers to a comment.
      if (annot.inReplyTo || (annot.annotationFlags ?? 0) & 2) continue;
      const comment: string = (annot.contentsObj?.str ?? "").replace(/\r\n?/g, "\n");
      const c = annot.color ? Array.from(annot.color as Uint8ClampedArray) : [255, 224, 102];
      const add = (q: number[], more: Pick<Highlight, "rects"> & Partial<Shown>) =>
        found.push({
          // Its place on the page: numbers inside the file change when another program saves it.
          id: `pdf-${a.citekey}-${n}-${[...q.slice(0, 2), ...q.slice(-2)].map(Math.round).join("-")}`,
          citekey: a.citekey,
          title: a.title,
          page: n,
          text: "",
          color: `rgb(${c.join(",")})`,
          comment,
          created: today(),
          pdf: fingerprint,
          fromPdf: true,
          annot: annot.id,
          ...more,
        });
      const markup = MARKUP[annot.subtype];
      if (markup !== undefined && annot.quadPoints) {
        const q: number[] = Array.from(annot.quadPoints);
        const rects: Highlight["rects"] = [];
        for (let i = 0; i + 7 < q.length; i += 8) {
          const xs = [q[i], q[i + 2], q[i + 4], q[i + 6]];
          const ys = [q[i + 1], q[i + 3], q[i + 5], q[i + 7]];
          rects.push(box(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)));
        }
        add(q, { rects, type: markup });
      } else if ((annot.subtype === "Text" || annot.subtype === "FreeText") && comment.trim()) {
        const at = box(...(annot.rect as [number, number, number, number]));
        // A comment is a small picture that not every file has: the app draws its own.
        add(annot.rect, { rects: [{ x: at.x, y: at.y, w: 0, h: 0 }], type: "note", drawn: annot.subtype === "FreeText" });
      } else if (annot.subtype === "Ink" && annot.inkLists?.length) {
        const unit = UNIT / vp.width;
        const width = Math.max(4, Math.round((annot.borderStyle?.width || 1) * unit));
        const strokes: Stroke[] = [...annot.inkLists].map((list: ArrayLike<number>) => {
          const p: number[] = [];
          for (let i = 0; i + 1 < list.length; i += 2) p.push(...(vp.convertToViewportPoint(list[i], list[i + 1]) as number[]).map((v) => v * unit));
          return { c: `rgb(${c.join(",")})`, w: width, p: thin(p) };
        });
        add(annot.rect, { rects: [box(...(annot.rect as [number, number, number, number]))], type: "ink", data: JSON.stringify(strokes) });
      } else if (DRAWINGS.has(annot.subtype)) {
        drawings.count++;
        drawings.page ||= n;
      }
    }
  }
  const text = found.some(isMarkup) || needText(fingerprint) ? await DocText.read(doc) : null;
  for (const h of found) if (isMarkup(h)) h.text = text!.text(text!.under(h.page, h.rects)) || "(highlight)";
  const places = found.filter((h) => !isMarkup(h));
  for (const h of places) h.text = await nearby(doc, h.page, h.rects[0].x, h.rects[0].y);
  return { fingerprint, text, highlights: found, drawings };
}

/** A version that could not be read has no `read`. */
export interface Loaded {
  label: string;
  path: string;
  read: VersionText | null;
}

export interface Carried {
  /** What to list for the paper: made in the app, and stored in the PDF files. */
  own: Shown[];
  inFiles: Shown[];
  /** The path of the PDF each highlight made in the app is on. */
  place: Map<string, string>;
  /** How many were copied now. */
  copied: number;
}

const plain = (h: Highlight) => normText(h.text.replace(/ \(part\)$/, ""));

/** Copy the highlights of the other versions to the first one, and say where every highlight is. */
export async function carryOver(a: Article, versions: Loaded[]): Promise<Carried> {
  const main = versions[0];
  const read = versions.filter((v) => v.read);
  const unread = versions.find((v) => !v.read);
  const place = new Map<string, string>();

  /** Which PDF a highlight was made on. Older ones don't say, and some programs save a PDF as a new one: then its text tells. */
  const findVersion = (h: Highlight): Loaded | undefined => {
    const known = h.pdf && read.find((v) => v.read!.fingerprint === h.pdf);
    if (known) return known;
    if ((!h.pdf || !isMarkup(h)) && versions.length === 1) return main;
    // Without a passage, only the file it was made on tells.
    if (!isMarkup(h)) return h.pdf ? undefined : main;
    const text = plain(h);
    const same = read.find(({ read: r }) => {
      if (!r!.text) return false;
      const under = r!.text.passage(r!.text.under(h.page, h.rects)).text;
      // "(part)": the text is that of the whole selection, over two pages.
      return h.text.endsWith(" (part)") ? !!under && text.includes(under) : sameText(under, text);
    });
    return same ?? (h.pdf ? undefined : main);
  };

  const mine = lib().highlights(a.citekey, a.title);
  for (const h of mine) {
    const v = findVersion(h);
    if (v) place.set(h.id, v.path);
  }

  const target = main.read;
  let copied = 0;
  const lost: Shown[] = [];
  const text = target?.text;
  /** What is on the first version already. */
  const there: { ranges: Range[]; comment: string }[] = [];
  const isListed = new Set(lib().paperHighlights(a.citekey, a.title).map((h) => h.id));
  const outside = mine.filter((h) => isListed.has(h.id) && place.get(h.id) !== main.path);
  const inMain = untouched(a, target?.highlights ?? []);
  const stored = versions.slice(1).flatMap((v) => untouched(a, v.read?.highlights ?? []).map((h) => ({ h, v })));
  const wanted: { h: Shown; v: Loaded | undefined }[] = [
    ...outside.map((h) => ({ h, v: versions.find((v) => v.path === place.get(h.id)) })),
    ...stored,
  ];
  if (text && wanted.length) {
    for (const h of [...mine.filter((x) => place.get(x.id) === main.path), ...inMain].filter(isMarkup))
      there.push({ ranges: text.under(h.page, h.rects), comment: h.comment });
  }

  const has = new Set(mine.map((h) => h.id));
  for (const { h, v } of wanted) {
    const id = copyId(h.id);
    // Highlights stored in files are read every time; copies of copies are moved.
    if (id !== h.id && (has.has(id) || lib().highlightDeleted(id))) continue;
    if (!isMarkup(h)) {
      lost.push({ ...h, elsewhere: (v ?? unread)?.label ?? REMOVED });
      continue;
    }
    const from = v?.read?.text;
    const under = from ? from.under(h.page, h.rects) : [];
    const passage: Passage = under.length ? from!.passage(under) : { before: "", text: h.text === "(highlight)" ? "" : plain(h), after: "" };
    const found = text?.find(passage);
    if (!found) {
      lost.push({ ...h, elsewhere: (v ?? unread)?.label ?? REMOVED });
      continue;
    }
    if (there.some((x) => overlap(x.ranges, found) > 0.8 && (!h.comment || h.comment === x.comment))) {
      // Highlighted by hand in both versions: one is enough. Deleting the copy says it was dealt with.
      await commit({ kind: "highlight-delete", id });
      has.add(id);
      continue;
    }
    const parts = text!.places(found);
    await saveCopies(h, parts.map((p) => ({ page: p.page, rects: p.rects, text: text!.text(p.ranges) })), target!.fingerprint);
    has.add(id);
    there.push({ ranges: found, comment: h.comment });
    copied++;
  }

  const lostIds = new Map(lost.map((h) => [h.id, h]));
  const own = lib().paperHighlights(a.citekey, a.title).map((h): Shown => lostIds.get(h.id) ?? h);
  // Copies made just now are on the first version.
  for (const h of own) if (!h.elsewhere) place.set(h.id, main.path);
  return { own, inFiles: [...inMain, ...lost.filter((h) => h.fromPdf)], place, copied };
}

/** Save the copy of a highlight on the first version: one for each page it covers. */
export async function saveCopies(h: Shown, parts: Pick<Highlight, "page" | "rects" | "text">[], fingerprint: string): Promise<void> {
  const id = copyId(h.id);
  const taken = new Set(lib().highlights(h.citekey, h.title).map((x) => x.id));
  const base = adopted(h);
  for (const [i, p] of parts.entries()) {
    let name = id;
    for (let n = 2; i && taken.has(name); n++) name = `${id}+${n}`;
    taken.add(name);
    await commit({ kind: "highlight", highlight: { ...base, ...p, id: name, pdf: fingerprint } });
  }
}
