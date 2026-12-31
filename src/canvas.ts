// The contents of a map file (JSON Canvas, https://jsoncanvas.org), and how its cards are named elsewhere.

import { citedPaper, LINK } from "./cite";
import type { Article } from "./db";
import { listed, listTitle, type ListSpec } from "./maplist";

export type Side = "top" | "right" | "bottom" | "left";

export interface CNode {
  id: string;
  type: "text" | "file" | "link" | "group";
  x: number;
  y: number;
  width: number;
  height: number;
  color?: string;
  text?: string;
  /** Makes a text card a list of papers, see maplist.ts. */
  papers?: ListSpec;
  file?: string;
  url?: string;
  label?: string;
}

export interface CEdge {
  id: string;
  fromNode: string;
  fromSide?: Side;
  toNode: string;
  toSide?: Side;
  toEnd?: "none" | "arrow";
  label?: string;
  color?: string;
}

export interface Canvas {
  nodes: CNode[];
  edges: CEdge[];
}

// Obsidian's preset colours "1"–"6".
const PRESETS: Record<string, string> = { "1": "#e03131", "2": "#f08c00", "3": "#f2c200", "4": "#2f9e44", "5": "#1c7ed6", "6": "#7048e8" };
export const colorOf = (c?: string) => (c ? PRESETS[c] ?? c : "");

export const paperFor = (file?: string): Article | undefined => (file?.endsWith(".md") ? citedPaper(file) : undefined);

/** The papers a card stands for: its own, or those of a list made by hand. A filter's papers come and go, so they don't count. */
export function papersOf(n: CNode): Article[] {
  if (n.type === "file") {
    const a = paperFor(n.file);
    return a ? [a] : [];
  }
  return n.papers && !n.papers.filter ? listed(n) : [];
}

const cut = (s: string, max = 48) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);

/** A paper's title up to the colon, as people call it. */
export const shortTitle = (a: Article) => cut(a.title.split(/:\s/)[0]);

/** A few words that say which card it is. */
export function cardName(n: CNode): string {
  if (n.type === "group") return n.label || "Group";
  if (n.type === "link") return cut(n.url ?? "Link");
  if (n.papers) return cut(listTitle(n));
  if (n.type === "file") {
    const a = paperFor(n.file);
    return a ? shortTitle(a) : (n.file ?? "").replace(/^.*\//, "").replace(/\.md$/, "");
  }
  const line = (n.text ?? "").split("\n").find((l) => l.trim()) ?? "";
  const plain = line
    .replace(new RegExp(LINK, "g"), (_, key: string, label?: string) => label ?? key)
    .replace(/^\s*(#+|>|[-*+](\s+\[[ xX]\])?|\d+\.)\s+/, "")
    .replace(/[*_`~]/g, "")
    .trim();
  return cut(plain || "Empty card");
}

export const byPlace = (a: CNode, b: CNode) => a.y - b.y || a.x - b.x;

/** The cards inside a group. */
export const inside = (g: CNode, nodes: CNode[]) =>
  nodes.filter((n) => n !== g && n.x >= g.x && n.y >= g.y && n.x + n.width <= g.x + g.width && n.y + n.height <= g.y + g.height);
