// List cards on mind maps. A list is a text card with a "papers" property, and its
// text is the same list in Markdown, so Obsidian shows it as a normal card:
//
//   papers: {"filter": {"project": "...", "read": 0}}  papers that match, looked up when shown.
//                                                      The text is a copy from the last save.
//   papers: {}                                         papers picked by hand. The text is the
//                                                      list, so editing it in Obsidian works.

import { $, esc, lib } from "./app";
import { LINK, citeLink, citedPaper } from "./cite";
import type { Article } from "./db";
import { shortVenue } from "./venues";

export interface ListFilter {
  project?: string;
  read?: number;
  tag?: string;
  venue?: string;
  year?: number;
}

export interface ListSpec {
  filter?: ListFilter;
}

/** The part of a map card used here. */
export interface ListCard {
  text?: string;
  papers?: ListSpec;
}

/** A paper of a list, or the text of a line whose paper isn't in the library. */
interface Entry {
  paper?: Article;
  line: string;
}

/** Longer lists are cut, so a filter on the whole library doesn't draw thousands of rows. */
const MAX_ROWS = 200;

// ---------- Text ----------

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const paperLine = (a: Article) => `- ${citeLink(a)} ${oneLine(a.title)}`;
const toText = (title: string, lines: string[]) => [`### ${title}`, "", ...lines].join("\n");

function parse(text = ""): { title: string; lines: string[] } {
  const lines = text.split("\n").filter((l) => l.trim());
  const title = /^#+\s/.test(lines[0] ?? "") ? lines.shift()!.replace(/^#+\s+/, "") : "";
  return { title, lines };
}

function toEntry(line: string): Entry {
  const link = LINK.exec(line);
  return { paper: link ? citedPaper(link[1]) : undefined, line };
}

// ---------- Contents ----------

/** Lists are looked up once until the library changes, because cards are drawn again on every move. */
const found = new Map<string, { papers: Article[]; total: number }>();
let foundIn: unknown;
let foundVersion = -1;

function matching(filter: ListFilter): { papers: Article[]; total: number } {
  const l = lib();
  if (foundIn !== l || foundVersion !== l.version) {
    found.clear();
    foundIn = l;
    foundVersion = l.version;
  }
  const key = JSON.stringify(filter);
  let result = found.get(key);
  if (!result) {
    const papers = l.search({ ...filter, limit: MAX_ROWS });
    result = { papers, total: papers.length < MAX_ROWS ? papers.length : l.count(filter) };
    found.set(key, result);
  }
  return result;
}

const parsed = new Map<string, { version: number; entries: Entry[] }>();

function picked(text = ""): Entry[] {
  const { version } = lib();
  let hit = parsed.get(text);
  if (!hit || hit.version !== version) {
    if (parsed.size > 100) parsed.clear();
    parsed.set(text, (hit = { version, entries: parse(text).lines.map(toEntry) }));
  }
  return hit.entries;
}

const more = (n: number) => `…and ${n.toLocaleString("en")} more`;

/** The card's text with a filter's current papers, for apps that only know the text. */
export function listText(card: ListCard): string {
  const filter = card.papers?.filter;
  if (!filter) return card.text ?? "";
  const { papers, total } = matching(filter);
  const lines = papers.map(paperLine);
  if (total > papers.length) lines.push("", more(total - papers.length));
  return toText(parse(card.text).title, lines);
}

/** The papers of a list made by hand. */
export const listed = (card: ListCard): Article[] => picked(card.text).flatMap((e) => e.paper ?? []);

export const listTitle = (card: ListCard): string => parse(card.text).title || "Papers";

export function listHtml(card: ListCard): string {
  const filter = card.papers?.filter;
  const { papers, total } = filter ? matching(filter) : { papers: [], total: 0 };
  const entries: Entry[] = filter ? papers.map((paper) => ({ paper, line: "" })) : picked(card.text);
  const count = filter ? total : entries.filter((e) => e.paper).length;
  const rows = entries
    .map(({ paper: a, line }) =>
      a
        ? `<li class="paper status-card" data-status="${a.read}" data-paper="${esc(a.citekey)}"><div class="title">${esc(a.title)}</div>
             <div class="meta">${esc(shortVenue(a.venue))} ${a.year ?? ""} · ${esc(a.citekey)}</div></li>`
        : `<li class="muted">${esc(line.replace(/^\s*[-*+]\s+/, ""))}</li>`,
    )
    .join("");
  return `<div class="list-head"><span class="name">${esc(parse(card.text).title || "Papers")}</span><span class="count">${count.toLocaleString("en")}</span></div>
    ${filter && describe(filter) !== parse(card.text).title ? `<div class="list-filter">${esc(describe(filter))}</div>` : ""}
    <ul class="list-rows">${rows || `<li class="muted">No papers${filter ? " match" : " yet"}</li>`}${
      total > papers.length ? `<li class="muted">${more(total - papers.length)}</li>` : ""
    }</ul>`;
}

const statusName = (read: number) => lib().statuses().find((s) => s.read === read)?.meaning ?? String(read);

function describe(f: ListFilter): string {
  const parts = [f.project ?? "All papers", f.read === undefined ? "" : statusName(f.read), f.tag, f.venue, f.year];
  return parts.filter((p) => p !== undefined && p !== "").join(" · ");
}

// ---------- Creating and editing ----------

const dialog = document.createElement("dialog");
dialog.className = "panel";
dialog.id = "list-dialog";
document.body.appendChild(dialog);

/** Ask what the list shows. Calls `onSave` with the card's new content, unless it is cancelled. */
export function editList(card: ListCard | null, project: string | undefined, onSave: (c: Required<ListCard>) => void): void {
  const l = lib();
  const old = parse(card?.text);
  let byFilter = card ? !!card.papers?.filter : true;
  const filter: ListFilter = { ...(card ? card.papers?.filter : { project, read: 0 }) };
  // A name made from the filter keeps following it.
  if (byFilter && old.title === describe(filter)) old.title = "";
  let entries = byFilter ? [] : old.lines.map(toEntry);

  const options = (items: [value: string, label: string][], current: unknown, all: string) => {
    const known = current === undefined || items.some(([v]) => v === String(current));
    return [["", all], ...items, ...(known ? [] : [[String(current), String(current)]])]
      .map(([v, label]) => `<option value="${esc(v)}" ${v === String(current ?? "") ? "selected" : ""}>${esc(label)}</option>`)
      .join("");
  };
  const same = (v: string): [string, string] => [v, v];

  dialog.innerHTML = `
    <button type="button" class="panel-close ghost small" aria-label="Close">✕</button>
    <form>
      <h2>${card ? "Edit list" : "New list"}</h2>
      <div class="checks">
        <label class="check"><input type="radio" name="mode" value="filter" ${byFilter ? "checked" : ""} /> Papers matching a filter</label>
        <label class="check"><input type="radio" name="mode" value="picked" ${byFilter ? "" : "checked"} /> Papers I choose</label>
      </div>
      <label>Name<input name="title" value="${esc(old.title)}" autocomplete="off" /></label>
      <div data-mode="filter">
        <div class="list-fields">
          <label>Project<select name="project">${options(l.projects().map((p) => same(p.name)), filter.project, "All papers")}</select></label>
          <label>Status<select name="read">${options(l.statuses().map((s) => [String(s.read), s.meaning]), filter.read, "Any status")}</select></label>
          <label>Tag<select name="tag">${options(l.allTags().map(same), filter.tag, "Any tag")}</select></label>
          <label>Venue<select name="venue">${options(l.venues().map((v) => same(v.value)), filter.venue, "Any venue")}</select></label>
          <label>Year<select name="year">${options(l.years().map((y) => same(y.value)), filter.year, "Any year")}</select></label>
        </div>
        <p class="muted" data-count></p>
      </div>
      <div data-mode="picked">
        <label>Add papers<input name="q" type="search" placeholder="Title, author or citekey" autocomplete="off" /></label>
        <ul class="hits" data-hits></ul>
        <ol class="list-picked" data-picked></ol>
      </div>
      <button>${card ? "Save" : "Add to the map"}</button>
    </form>`;

  const form = dialog.querySelector("form")!;
  const part = (sel: string) => dialog.querySelector<HTMLElement>(sel)!;
  const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement;

  /** Used when the name is left empty. */
  const suggested = () => (byFilter ? describe(filter) : "Papers");

  const update = () => {
    for (const key of ["project", "tag", "venue"] as const) filter[key] = field(key).value || undefined;
    for (const key of ["read", "year"] as const) filter[key] = field(key).value === "" ? undefined : Number(field(key).value);
    dialog.querySelectorAll<HTMLElement>("[data-mode]").forEach((d) => (d.hidden = (d.dataset.mode === "filter") !== byFilter));
    if (byFilter) {
      const n = l.count(filter);
      part("[data-count]").textContent = `${n.toLocaleString("en")} ${n === 1 ? "paper" : "papers"} now. The list follows your library.`;
    }
    (field("title") as HTMLInputElement).placeholder = suggested();
  };

  const showPicked = () => {
    part("[data-picked]").innerHTML = entries
      .map(
        ({ paper, line }, i) => `<li><span class="title">${esc(paper?.title ?? line)}</span>
          <button type="button" class="ghost small" data-up="${i}" aria-label="Move up" ${i ? "" : "disabled"}>↑</button>
          <button type="button" class="ghost small" data-remove="${i}" aria-label="Remove">✕</button></li>`,
      )
      .join("");
  };

  const showHits = () => {
    const text = field("q").value.trim();
    const hits = text.length < 2 ? [] : l.search({ text, limit: 8 });
    part("[data-hits]").innerHTML = hits
      .map((a, i) => {
        const added = entries.some((e) => e.paper?.citekey === a.citekey);
        return `<li><button type="button" class="hit" data-i="${i}" ${added ? "disabled" : ""}><span class="title">${esc(a.title)}</span>
          <span class="meta">${added ? "Added" : `${esc(shortVenue(a.venue))} ${a.year ?? ""} · ${esc(a.citekey)}`}</span></button></li>`;
      })
      .join("");
    part("[data-hits]").querySelectorAll<HTMLButtonElement>("[data-i]").forEach((b) => {
      b.onclick = () => {
        const paper = hits[Number(b.dataset.i)];
        entries.push({ paper, line: paperLine(paper) });
        showPicked();
        showHits();
      };
    });
  };

  form.onchange = (e) => {
    const t = e.target as HTMLInputElement;
    if (t.name === "mode") byFilter = t.value === "filter";
    update();
  };
  field("q").oninput = showHits;
  field("q").onkeydown = (e) => {
    if ((e as KeyboardEvent).key !== "Enter") return;
    // Enter adds the first paper found rather than closing the form.
    e.preventDefault();
    part("[data-hits]").querySelector<HTMLButtonElement>(".hit:not(:disabled)")?.click();
  };
  part("[data-picked]").onclick = (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("button");
    if (!b) return;
    if (b.dataset.remove) entries.splice(Number(b.dataset.remove), 1);
    else {
      const i = Number(b.dataset.up);
      entries.splice(i - 1, 0, ...entries.splice(i, 1));
    }
    showPicked();
    showHits();
  };
  part(".panel-close").onclick = () => dialog.close();
  form.onsubmit = (e) => {
    e.preventDefault();
    const title = oneLine(field("title").value) || suggested();
    dialog.close();
    const papers: ListSpec = byFilter ? { filter } : {};
    onSave({ papers, text: byFilter ? listText({ papers, text: toText(title, []) }) : toText(title, entries.map((x) => x.line)) });
    $("map-stage").focus({ preventScroll: true });
  };

  update();
  showPicked();
  dialog.showModal();
}
