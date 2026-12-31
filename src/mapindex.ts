// Which maps a paper is on, and what it is linked to there.

import { get } from "./cache";
import { cardName, papersOf, type Canvas } from "./canvas";
import type { Article } from "./db";
import * as drive from "./drive";
import type { ListedMap } from "./mapfiles";

/** The maps as last read. Read again when the list of maps says the file changed. */
const known = new Map<string, { modified: string; canvas: Canvas }>();

/** Keep a map that was just saved here. */
export function mapSaved(path: string, canvas: Canvas): void {
  const k = known.get(path);
  if (k) k.canvas = canvas;
}

async function contents(m: ListedMap): Promise<Canvas> {
  const k = known.get(m.path);
  if (k?.modified === m.modified) return k.canvas;
  const cached = await get<{ canvas: Canvas; dirty?: boolean }>(`map:${m.path}`);
  // Changes that never reached OneDrive.
  if (cached?.dirty) return cached.canvas;
  try {
    const c = JSON.parse(new TextDecoder().decode(await drive.downloadById(m.id)) || "{}") as Partial<Canvas>;
    const canvas = { nodes: c.nodes ?? [], edges: c.edges ?? [] };
    known.set(m.path, { modified: m.modified, canvas });
    return canvas;
  } catch (err) {
    if (cached) return cached.canvas;
    throw err;
  }
}

export interface Place {
  map: ListedMap;
  /** The list it is in, when it has no card of its own. */
  list?: string;
  from: { name: string; label?: string }[];
  to: { name: string; label?: string }[];
}

export async function placesOf(a: Article, maps: ListedMap[]): Promise<Place[]> {
  const found = await Promise.all(
    maps.map(async (map): Promise<Place | null> => {
      // A map that can't be read doesn't hide the others.
      const canvas = await contents(map).catch(() => null);
      const cards = canvas?.nodes.filter((n) => papersOf(n).some((p) => p.citekey === a.citekey)) ?? [];
      if (!canvas || !cards.length) return null;
      const own = cards.filter((n) => n.type === "file");
      const ids = new Set((own.length ? own : cards).map((n) => n.id));
      const other = (id: string, label?: string) => {
        const n = canvas.nodes.find((x) => x.id === id);
        return n ? [{ name: cardName(n), label }] : [];
      };
      return {
        map,
        list: own.length ? undefined : cardName(cards[0]),
        from: canvas.edges.filter((e) => ids.has(e.toNode)).flatMap((e) => other(e.fromNode, e.label)),
        to: canvas.edges.filter((e) => ids.has(e.fromNode)).flatMap((e) => other(e.toNode, e.label)),
      };
    }),
  );
  return found.filter((p) => p !== null);
}

/** What is written on each map: its cards, the names of its papers and groups, and its links. */
export async function listTexts(maps: ListedMap[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  await Promise.all(
    maps.map(async (m) => {
      const canvas = await contents(m).catch(() => null);
      if (!canvas) return;
      const cards = canvas.nodes.map((n) => {
        const names = papersOf(n).map((a) => a.title);
        return n.type === "text" && !n.papers ? (n.text ?? "") : [cardName(n), n.url, ...names].filter(Boolean).join(" · ");
      });
      out.set(m.path, [...cards, ...canvas.edges.map((e) => e.label ?? "")].filter((t) => t.trim()));
    }),
  );
  return out;
}
