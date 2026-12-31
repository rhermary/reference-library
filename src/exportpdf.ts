// A copy of a PDF with the highlights, notes and handwriting of the app in it, as annotations that
// Adobe, Preview and others show and can change. The PDF in the library is not touched.

import { PDFDict, PDFDocument, PDFHexString, PDFName, PDFRef, type PDFObject, type PDFPage } from "@cantoo/pdf-lib";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { isInk, isMarkup, isNote, strokesOf, UNIT } from "./annotations";
import type { Shown } from "./carry";
import type { Highlight } from "./db";
import { COLORS } from "./notepanel";

type Point = [number, number];
const n2 = (v: number) => Math.round(v * 100) / 100;

/** Red, green and blue from 0 to 1, of "#ffe066" or "rgb(1,2,3)". */
function rgb(color: string): number[] {
  const c = COLORS[color] ?? color;
  const hex = /^#([0-9a-f]{6})/i.exec(c)?.[1];
  const parts = hex ? [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)) : (c.match(/\d+/g) ?? [255, 224, 102]).slice(0, 3).map(Number);
  return parts.map((v) => n2(v / 255));
}

/** `own` is added; `gone` was in the file, and was changed or deleted in the app. */
export async function exportPdf(bytes: Uint8Array, doc: PDFDocumentProxy, own: Highlight[], gone: Shown[]): Promise<Uint8Array> {
  const pdf = await PDFDocument.load(bytes.slice(), { updateMetadata: false, ...(await isEncrypted(doc) ? { password: "" } : {}) });
  const { context } = pdf;
  for (const [i, page] of pdf.getPages().entries()) {
    const n = i + 1;
    remove(page, gone.filter((h) => h.page === n));
    const here = own.filter((h) => h.page === n);
    if (!here.length) continue;
    const vp = (await doc.getPage(n)).getViewport({ scale: 1 });
    /** From fractions of the page as it is seen to the units of the file, whatever its rotation and margins. */
    const at = (x: number, y: number): Point => (vp.convertToPdfPoint(x * vp.width, y * vp.height) as number[]).map(n2) as Point;
    for (const h of here) {
      const base = {
        Type: "Annot",
        F: 4,
        P: page.ref,
        NM: PDFHexString.fromText(h.id),
        Contents: PDFHexString.fromText(h.comment),
        M: PDFHexString.fromText(pdfDate(h.created)),
      };
      const add = (more: Record<string, unknown>) => page.node.addAnnot(context.register(context.obj({ ...base, ...more } as Parameters<typeof context.obj>[0]) as PDFObject));
      /** What is drawn: viewers that don't draw annotations themselves use it. */
      const look = (box: number[], ops: string, state?: Record<string, unknown>) =>
        context.obj({
          N: context.register(
            context.stream(ops, {
              Type: "XObject",
              Subtype: "Form",
              BBox: box,
              Resources: state ? { ExtGState: { G: state } } : {},
            } as Parameters<typeof context.stream>[1]),
          ),
        });
      if (isNote(h)) {
        const [x, y] = at(h.rects[0].x, h.rects[0].y);
        add({ Subtype: "Text", Name: "Comment", C: rgb(h.color), Rect: [x, y - 20, x + 20, y] });
        continue;
      }
      if (isInk(h)) {
        // One annotation for each pen, since it has one colour and one width.
        const pens = new Map<string, Point[][]>();
        for (const s of strokesOf(h)) {
          const points: Point[] = [];
          for (let k = 0; k + 1 < s.p.length; k += 2) points.push((vp.convertToPdfPoint((s.p[k] / UNIT) * vp.width, (s.p[k + 1] / UNIT) * vp.width) as number[]).map(n2) as Point);
          const key = `${s.w} ${s.c}`;
          pens.set(key, [...(pens.get(key) ?? []), points]);
        }
        let first = true;
        for (const [key, lines] of pens) {
          const width = n2((Number(key.split(" ")[0]) / UNIT) * vp.width);
          const color = rgb(key.slice(key.indexOf(" ") + 1));
          const box = around(lines.flat(), width);
          add({
            Subtype: "Ink",
            NM: PDFHexString.fromText(first ? h.id : `${h.id} ${key}`),
            Contents: PDFHexString.fromText(first ? h.comment : ""),
            C: color,
            BS: { W: width, S: "S" },
            Rect: box,
            InkList: lines.map((l) => l.flat()),
            AP: look(box, `${color.join(" ")} RG ${width} w 1 J 1 j\n${lines.map(curve).join("\n")}`),
          });
          first = false;
        }
        continue;
      }
      if (!isMarkup(h)) continue;
      const color = rgb(h.color);
      // Top left, top right, bottom left, bottom right, as Adobe writes them.
      const quads = h.rects.map((r) => [at(r.x, r.y), at(r.x + r.w, r.y), at(r.x, r.y + r.h), at(r.x + r.w, r.y + r.h)]);
      const box = around(quads.flat(), 1);
      const line = (a: Point, b: Point) => `${a.join(" ")} m ${b.join(" ")} l S`;
      const middle = (a: Point, b: Point): Point => [n2((a[0] + b[0]) / 2), n2((a[1] + b[1]) / 2)];
      const type = h.type === "underline" ? "Underline" : h.type === "strikeout" ? "StrikeOut" : "Highlight";
      const ops =
        type === "Highlight"
          ? `/G gs ${color.join(" ")} rg\n${quads.map(([a, b, c, d]) => `${a.join(" ")} m ${b.join(" ")} l ${d.join(" ")} l ${c.join(" ")} l h f`).join("\n")}`
          : `${color.join(" ")} RG 1.2 w\n${quads.map(([a, b, c, d]) => (type === "Underline" ? line(c, d) : line(middle(a, c), middle(b, d)))).join("\n")}`;
      add({ Subtype: type, C: color, CA: type === "Highlight" ? 0.55 : 1, Rect: box, QuadPoints: quads.flat(2), AP: look(box, ops, type === "Highlight" ? { Type: "ExtGState", BM: "Multiply", ca: 0.55 } : undefined) });
    }
  }
  return pdf.save();
}

const isEncrypted = async (doc: PDFDocumentProxy) => !!((await doc.getMetadata().catch(() => null))?.info as { EncryptFilterName?: string } | undefined)?.EncryptFilterName;

const pdfDate = (iso: string) => `D:${new Date(iso || Date.now()).toISOString().replace(/\D/g, "").slice(0, 14)}Z`;

function around(points: Point[], margin: number): number[] {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return [Math.min(...xs) - margin, Math.min(...ys) - margin, Math.max(...xs) + margin, Math.max(...ys) + margin].map(n2);
}

/** The same smooth line as on screen (pathOf). PDF only has cubic curves. */
function curve(p: Point[]): string {
  if (p.length < 3) return `${p[0].join(" ")} m ${(p[1] ?? [p[0][0] + 0.01, p[0][1]]).join(" ")} l S`;
  let d = `${p[0].join(" ")} m`;
  let from = p[0];
  for (let i = 1; i < p.length - 1; i++) {
    const to: Point = [(p[i][0] + p[i + 1][0]) / 2, (p[i][1] + p[i + 1][1]) / 2];
    const control = (end: Point) => [end[0] + (2 / 3) * (p[i][0] - end[0]), end[1] + (2 / 3) * (p[i][1] - end[1])];
    d += ` ${[...control(from), ...control(to), ...to].map(n2).join(" ")} c`;
    from = to;
  }
  return `${d} ${p[p.length - 1].join(" ")} l S`;
}

/** Take annotations out of a page, with their pop-ups and answers. */
function remove(page: PDFPage, gone: Shown[]): void {
  const annots = page.node.Annots();
  if (!annots || !gone.length) return;
  const ids = new Set(gone.map((h) => h.annot));
  // pdf.js calls object 12 "12R", and "12R1" when it isn't the first of that number.
  const idOf = (o: PDFObject | undefined) => (o instanceof PDFRef ? `${o.objectNumber}R${o.generationNumber || ""}` : "");
  for (let i = annots.size() - 1; i >= 0; i--) {
    const dict = page.node.context.lookupMaybe(annots.get(i), PDFDict);
    const linked = (key: string) => ids.has(idOf(dict?.get(PDFName.of(key))));
    if (ids.has(idOf(annots.get(i))) || linked("Parent") || linked("IRT")) annots.remove(i);
  }
}

export function download(bytes: Uint8Array, name: string): void {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "application/pdf" }));
  a.download = name;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}
