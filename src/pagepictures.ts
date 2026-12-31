// Pictures of the first page of PDFs, for the cards of Scratch. OneDrive makes its own; in a folder of this
// computer, or when OneDrive has none, page 1 is drawn here and the picture is kept on this device.

import { get, set } from "./cache";
import * as drive from "./drive";
import { withPdf } from "./pdfsource";

interface PdfFile {
  id: string;
  lastModified: string;
}

const WIDTH = 360;
/** What was found since the app was opened. "" for a PDF that can't be drawn. */
const known = new Map<string, string>();
const keyOf = (f: PdfFile) => `${f.id} ${f.lastModified}`;

/** The picture of a PDF, if it is there already. */
export const pictureOf = (f: PdfFile): string => known.get(keyOf(f)) ?? "";

const waiting: { img: HTMLImageElement; file: PdfFile }[] = [];
let working = 0;

/** Pictures are only looked for once they are about to be seen. */
const seen = new IntersectionObserver(
  (entries) => {
    for (const e of entries) {
      const img = e.target as HTMLImageElement;
      const file = files.get(img);
      if (!e.isIntersecting || !file) continue;
      seen.unobserve(img);
      waiting.push({ img, file });
      void work();
    }
  },
  { rootMargin: "200px" },
);
const files = new WeakMap<HTMLImageElement, PdfFile>();

/** Show the picture of a PDF in this image. */
export function fillPicture(img: HTMLImageElement, file: PdfFile): void {
  if (known.has(keyOf(file)) || !file.id) return;
  files.set(img, file);
  seen.observe(img);
}

async function work(): Promise<void> {
  if (working >= 2) return;
  working++;
  for (let next = waiting.shift(); next; next = waiting.shift()) {
    const { img, file } = next;
    // The page was left, or drawn again.
    if (!img.isConnected) continue;
    if (!known.has(keyOf(file))) known.set(keyOf(file), await find(file).catch(() => ""));
    const src = known.get(keyOf(file));
    if (src) img.src = src;
  }
  working--;
}

async function find(file: PdfFile): Promise<string> {
  const key = `picture:${file.id}`;
  const kept = await get<{ modified: string; src: string }>(key);
  if (kept?.modified === file.lastModified) return kept.src;
  const theirs = await drive.thumbnail(file.id).catch(() => null);
  // Its address only works for a while, so it isn't kept.
  if (theirs && (await loads(theirs))) return theirs;
  const src = await draw(await drive.downloadById(file.id));
  await set(key, { modified: file.lastModified, src });
  return src;
}

const loads = (src: string) =>
  new Promise<boolean>((done) => {
    const img = new Image();
    img.onload = () => done(true);
    img.onerror = () => done(false);
    img.src = src;
  });

const draw = (bytes: Uint8Array): Promise<string> =>
  withPdf(bytes, async (doc) => {
    const page = await doc.getPage(1);
    const viewport = page.getViewport({ scale: WIDTH / page.getViewport({ scale: 1 }).width });
    const canvas = document.createElement("canvas");
    canvas.width = WIDTH;
    canvas.height = Math.floor(viewport.height);
    await page.render({ canvas, viewport }).promise;
    return canvas.toDataURL("image/jpeg", 0.8);
  });
