// Says where on a page something is: the heading above it, or else the line it is next to.

import type { PDFDocumentProxy } from "pdfjs-dist";

interface Line {
  text: string;
  x: number;
  right: number;
  y: number;
  size: number;
}

const HEADING = /^(?:(?:\d{1,2}|[A-Z]|[IVX]{1,4})(?:\.\d{1,2})*\.? {1,3}\p{Lu}[^.]*|Abstract|Introduction|Related Works?|Conclusions?|Discussion|References|Acknowledge?ments?|Appendix.*)$/u;
const WORDS = 7;

async function linesOf(doc: PDFDocumentProxy, n: number): Promise<Line[]> {
  const page = await doc.getPage(n);
  const vp = page.getViewport({ scale: 1 });
  const lines: Line[] = [];
  for (const i of (await page.getTextContent()).items) {
    if (!("str" in i) || !i.str.trim()) continue;
    const [a, b, , , e, f] = i.transform as number[];
    if (Math.abs(b) > Math.abs(a) * 0.1) continue;
    const [px, py] = vp.convertToViewportPoint(e, f);
    const size = i.height || Math.abs(a);
    const last = lines[lines.length - 1];
    const gap = last ? px - last.right : 0;
    // The next words of the same line, but not those of the next column.
    if (last && Math.abs(last.y - py) < size * 0.4 && gap > -size && gap < size * 2) {
      last.text += (gap > size * 0.12 && !last.text.endsWith(" ") ? " " : "") + i.str;
      last.right = px + i.width;
    } else lines.push({ text: i.str, x: px, right: px + i.width, y: py, size });
  }
  return lines.map((l) => ({ ...l, text: l.text.replace(/\s+/g, " ").trim(), x: l.x / vp.width, right: l.right / vp.width, y: l.y / vp.height }));
}

/** `x` and `y` are fractions of the page. Empty when the page has no text, e.g. when it is scanned. */
export async function nearby(doc: PDFDocumentProxy, page: number, x: number, y: number): Promise<string> {
  const lines = await linesOf(doc, page).catch((): Line[] => []);
  // Text of the same column, or as wide as the page. In the margin, the closest column.
  const away = (l: Line) => Math.max(0, l.x - x, x - l.right);
  const closest = Math.min(...lines.filter((l) => l.right - l.x > 0.15).map(away));
  const column = lines.filter((l) => away(l) <= closest + 0.12);
  const heading = column
    .filter((l) => l.y <= y + 0.015 && l.text.length <= 80 && HEADING.test(l.text))
    .sort((p, q) => q.y - p.y)[0];
  if (heading) return heading.text;
  const line = (column.length ? column : lines).sort((p, q) => Math.abs(p.y - y) - Math.abs(q.y - y))[0];
  if (!line) return "";
  const words = line.text.split(" ");
  return words.length > WORDS ? `${words.slice(0, WORDS).join(" ")}…` : line.text;
}
