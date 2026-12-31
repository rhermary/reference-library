// The picture of the page a paper was left at, for "Continue reading" on the Today page. It is taken when the
// paper is closed. For a paper read on another device, or closed before its page was drawn, it is drawn from the PDF.

import { get, set } from "./cache";
import type { Article, Position } from "./db";
import { withPdf } from "./pdfsource";

interface Picture {
  /** 0 when not known: kept by an earlier version of the app. */
  page: number;
  src: string;
}

const WIDTH = 360;
const keyOf = (citekey: string) => `thumb:${citekey}`;

/** Seen since the app was opened, so that drawing the Today page again doesn't make them blink. */
const known = new Map<string, Picture>();
const drawing = new Map<string, Promise<string | null>>();

export async function keepPicture(citekey: string, page: number, src: string): Promise<void> {
  known.set(citekey, { page, src });
  await set(keyOf(citekey), { page, src } satisfies Picture);
}

/** The picture if it was seen already, maybe of the page before. */
export const knownPicture = (citekey: string): string | undefined => known.get(citekey)?.src;

/** Give `show` the picture kept on this device, then the right one if that was of another page. False if there is none. */
export async function findPicture(a: Article & Position, show: (src: string) => void): Promise<boolean> {
  let have = known.get(a.citekey);
  if (!have) {
    const kept = await get<Picture | string>(keyOf(a.citekey)).catch(() => undefined);
    have = typeof kept === "string" ? { page: 0, src: kept } : kept;
    if (have) known.set(a.citekey, have);
  }
  if (have) show(have.src);
  if (!a.pdf_path || (have && (!have.page || have.page === a.page))) return !!have;
  const id = `${a.pdf_path} ${a.page}`;
  let work = drawing.get(id);
  if (!work) {
    work = draw(a.pdf_path, a.page)
      .then(async (src) => {
        await keepPicture(a.citekey, a.page, src).catch(() => undefined);
        return src;
      })
      // Offline, for instance: tried again the next time the page is shown.
      .catch(() => null)
      .finally(() => drawing.delete(id));
    drawing.set(id, work);
  }
  const src = await work;
  if (src) show(src);
  return !!(src || have);
}

async function draw(path: string, n: number): Promise<string> {
  // The PDF stays on this device, so continuing to read is faster too.
  const { bytes } = await (await import("./viewer")).loadBytes(path);
  return withPdf(bytes, async (doc) => {
    const page = await doc.getPage(Math.min(n, doc.numPages));
    const viewport = page.getViewport({ scale: WIDTH / page.getViewport({ scale: 1 }).width });
    const canvas = document.createElement("canvas");
    canvas.width = WIDTH;
    canvas.height = Math.floor(viewport.height);
    await page.render({ canvas, viewport }).promise;
    return canvas.toDataURL("image/jpeg", 0.8);
  });
}
