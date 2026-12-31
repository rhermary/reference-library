// Citations between papers. In files they are Obsidian links with a readable
// label, [[Kim2023SomeTitle|Kim et al., 2023]], so they also work in Obsidian.
// In the app they are shown as [Kim et al., 2023] and open the paper's note.

import { lib } from "./app";
import { splitList, type Article } from "./db";

/** [[target]] or [[target|label]] */
export const LINK = /\[\[([^\]|\n]+)(?:\|([^\]\n]+))?\]\]/;

const PARTICLES = new Set(["van", "von", "der", "den", "de", "del", "della", "di", "da", "dos", "du", "la", "le", "ter", "ten", "bin", "al"]);

export function surname(author: string): string {
  const words = author
    .replace(/\s+\d{4}$/, "") // DBLP numbers people with the same name: "Wei Wang 0001"
    .split(/\s+/)
    .filter((w) => w && !/^(jr|sr|ii|iii|iv)\.?$/i.test(w));
  let i = words.length - 1;
  while (i > 1 && PARTICLES.has(words[i - 1])) i--;
  return words.slice(Math.max(0, i)).join(" ");
}

/** "Kim, 2023", "Kim and Lee, 2023" or "Kim et al., 2023" */
export function citeLabel(a: Article): string {
  const names = splitList(a.authors).map(surname);
  const who = names.length > 2 ? `${names[0]} et al.` : names.join(" and ") || a.citekey;
  return a.year ? `${who}, ${a.year}` : who;
}

export function citeLink(a: Article): string {
  return `[[${a.citekey}|${citeLabel(a).replace(/[[\]|]/g, "")}]]`;
}

/** The paper a link points to: "key", "Papers/key", "key.md" or "key#heading". */
export function citedPaper(target: string): Article | undefined {
  const key = target.replace(/#.*$/, "").replace(/^.*\//, "").replace(/\.md$/, "").trim();
  return key ? lib().byCitekey(key) : undefined;
}
