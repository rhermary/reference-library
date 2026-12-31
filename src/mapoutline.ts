// A map as a list to read on a phone: each card is followed by the cards its links go to,
// and each group of the map is a part with a heading.

import { byPlace, cardName, colorOf, inside, paperFor, type Canvas, type CEdge, type CNode } from "./canvas";
import { esc } from "./app";
import { listHtml } from "./maplist";
import { renderMarkdown } from "./markdown";
import { shortVenue } from "./venues";

interface Item {
  node: CNode;
  /** The link from the card just above. */
  link?: CEdge;
  /** The other links to this card. */
  others: CEdge[];
}

interface Part {
  group?: CNode;
  items: Item[];
}

export function outline(canvas: Canvas): Part[] {
  const cards = canvas.nodes.filter((n) => n.type !== "group");
  const byId = new Map(cards.map((n) => [n.id, n]));
  const edges = canvas.edges.filter((e) => e.fromNode !== e.toNode && byId.has(e.fromNode) && byId.has(e.toNode));
  const groups = canvas.nodes.filter((n) => n.type === "group").sort(byPlace);
  // A card belongs to the smallest group around it.
  const home = new Map<CNode, CNode>();
  for (const g of [...groups].sort((a, b) => b.width * b.height - a.width * a.height)) for (const n of inside(g, cards)) home.set(n, g);

  return [undefined, ...groups].map((group) => {
    const mine = cards.filter((n) => home.get(n) === group).sort(byPlace);
    const here = new Set(mine.map((n) => n.id));
    const items: Item[] = [];
    const seen = new Set<string>();
    const visit = (node: CNode) => {
      if (seen.has(node.id)) return;
      seen.add(node.id);
      const incoming = edges.filter((e) => e.toNode === node.id);
      const above = items[items.length - 1]?.node.id;
      const link = incoming.find((e) => e.fromNode === above);
      items.push({ node, link, others: incoming.filter((e) => e !== link) });
      edges
        .filter((e) => e.fromNode === node.id && here.has(e.toNode))
        .map((e) => byId.get(e.toNode)!)
        .sort(byPlace)
        .forEach(visit);
    };
    mine.filter((n) => !edges.some((e) => e.toNode === n.id && here.has(e.fromNode))).forEach(visit);
    // Cards that only link to each other in a circle.
    mine.forEach(visit);
    return { group, items };
  }).filter((p) => p.items.length || p.group);
}

function cardHtml(n: CNode): string {
  const color = colorOf(n.color);
  const style = color ? `style="--node:${esc(color)}"` : "";
  if (n.papers) return `<div class="outline-card list" ${style}>${listHtml(n)}</div>`;
  if (n.type === "file") {
    const a = paperFor(n.file);
    return a
      ? `<button class="outline-card status-card" data-status="${a.read}" data-paper="${esc(a.citekey)}"><span class="title">${esc(a.title)}</span>
          <span class="meta">${esc(shortVenue(a.venue))} ${a.year ?? ""}</span></button>`
      : `<div class="outline-card muted" ${style}>${esc(n.file)}</div>`;
  }
  if (n.type === "link") return `<div class="outline-card" ${style}><a href="${esc(n.url)}" target="_blank" rel="noopener">${esc(n.url)}</a></div>`;
  return `<div class="outline-card markdown" ${style}>${renderMarkdown(n.text ?? "")}</div>`;
}

export function outlineHtml(canvas: Canvas): string {
  const names = new Map(canvas.nodes.map((n) => [n.id, n]));
  const parts = outline(canvas);
  if (!parts.length) return `<p class="muted">This map is empty. Put papers on it from the Papers tab, or open the Map tab to draw.</p>`;
  return parts
    .map(
      ({ group, items }) =>
        (group ? `<h3>${esc(cardName(group))}</h3>` : "") +
        `<ul>${items
          .map(
            ({ node, link, others }) => `<li>
              ${link ? `<p class="outline-link">${esc(link.label)}</p>` : ""}
              ${others.map((e) => `<p class="outline-other">${link ? "also from" : "from"} ${esc(cardName(names.get(e.fromNode)!))}${e.label ? `, ${esc(e.label)}` : ""}</p>`).join("")}
              ${cardHtml(node)}</li>`,
          )
          .join("")}</ul>`,
    )
    .join("");
}
