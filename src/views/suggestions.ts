// Suggestions: papers found for the user. The Scratch page has a card for each question that was
// asked, laid out like the folders, and a card opens a page with its papers.
// Nothing here is in the library until it is added.

import { $, app, commit, esc, lib, readFile, showPanel, today } from "../app";
import { makeCitekey, uniqueCitekey } from "../citekey";
import { normTitle, TO_READ, type Article } from "../db";
import * as store from "../suggestions";
import type { Suggestion } from "../suggestions";
import { hasAcronym } from "../venues";
import { openAdd } from "./add";
import { paperMeta } from "./inbox";

/**
 * In app.openTopic, what tells the page of a question from the folders of _Scratch.
 * OneDrive has no folders with this character.
 */
const ASKED = "?";
export const questionOf = (topic: string | null) => (topic?.startsWith(ASKED) ? topic.slice(ASKED.length) : null);

/** The papers whose abstract is shown. */
const abstracts = new Set<string>();
/** The project new papers of a topic go in. */
const projects = new Map<string, string>();
/** What the buttons on screen are about. */
let shown: Suggestion[] = [];
/** What the last action did, and how to take it back. */
let done = "";
/** The page that is said on. */
let doneOn = "";
let undo: Suggestion | null = null;
let redraw = () => {};

const same = (a: { title: string }, b: { title: string }) => normTitle(a.title) === normTitle(b.title);

export function initSuggestions(draw: () => void): void {
  redraw = draw;
  store.hooks.changed = () => {
    draw();
    app.navChanged();
  };
  $("topic").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-sug]");
    if (b) void act(b).catch((err: Error) => alert(`That didn't work: ${err.message}`));
  });
  $("topic").addEventListener("change", (e) => {
    const select = e.target as HTMLElement;
    if (select instanceof HTMLSelectElement && select.dataset.sugProject !== undefined) projects.set(select.dataset.sugProject, select.value);
  });
}

/** Papers of the library with these titles, by normTitle(). */
function inLibrary(list: Suggestion[]): Map<string, Article> {
  return new Map(lib().byNormTitle(list.map((p) => normTitle(p.title))).map((a) => [normTitle(a.title), a]));
}

/** How many papers wait for a decision, for the sidebar. */
export function newSuggestions(): number {
  const list = store.open().filter((p) => p.state === "new");
  const known = inLibrary(list);
  return list.filter((p) => !known.has(normTitle(p.title))).length;
}

/** Take in lists of suggestions that were dropped or chosen. */
export async function receiveLists(files: File[]): Promise<void> {
  const said: string[] = [];
  const asked = new Set<string>();
  for (const f of files) {
    try {
      const { topics, added, known } = await store.receive(f.name, await readFile(f));
      topics.forEach((t) => asked.add(t));
      const before = known ? `${known} suggested before ${known === 1 ? "was" : "were"} left as ${known === 1 ? "it is" : "they are"}` : "";
      said.push(added ? `${added} paper${added === 1 ? "" : "s"} added to your suggestions${before && `; ${before}`}.` : `Nothing new: ${before}.`);
    } catch (err) {
      said.push((err as Error).message);
    }
  }
  showPanel(null);
  doneOn = asked.size === 1 ? ASKED + [...asked][0] : "";
  done = said.join(" ");
  undo = null;
  app.showTopic(doneOn);
  redraw();
  document.getElementById("suggestions")?.scrollIntoView();
}

/** Show a suggestion on the page of its question. */
export function showSuggestion(p: Suggestion): void {
  app.showTopic(ASKED + p.topic);
  $("topic").querySelector(`li[data-n="${shown.findIndex((x) => same(x, p))}"]`)?.scrollIntoView({ block: "center" });
}

async function act(b: HTMLElement): Promise<void> {
  const what = b.dataset.sug!;
  if (what === "undo") {
    const p = undo;
    undo = null;
    done = "";
    if (p) await store.setState(p, p.state);
    return;
  }
  if (what === "sync") return store.sync();
  if (what === "go") return $("suggestions").scrollIntoView();
  if (what === "open") return app.showTopic(ASKED + b.dataset.of!);
  if (what === "clear") {
    const left = store.open().filter((p) => p.topic === b.dataset.of);
    if (!confirm(`Dismiss the ${left.length} papers left here? They won't be suggested again.`)) return;
    for (const p of left) await store.setState(p, "dismissed");
    return app.showTopic("");
  }
  const n = Number(b.closest<HTMLElement>("li[data-n]")!.dataset.n);
  const p = shown[n];
  const focus = () => ($("topic").querySelector<HTMLElement>(`li[data-n="${n}"] [data-sug=${what}]`) ?? $("topic").querySelector<HTMLElement>(`li[data-n="${n}"] [data-sug]`))?.focus();
  if (what === "abstract") {
    const key = normTitle(p.title);
    if (!abstracts.delete(key)) abstracts.add(key);
    redraw();
    return focus();
  }
  if (what === "note") return (await import("../notepopup")).openNotePopup(inLibrary([p]).get(normTitle(p.title))!);
  if (what === "add") {
    await add(p);
    return focus();
  }
  undo = p;
  doneOn = app.openTopic ?? "";
  done = what === "later" ? `Kept “${p.title}” for later.` : what === "new" ? "" : `Dismissed “${p.title}”.`;
  if (!done) undo = null;
  await store.setState(p, what as store.State);
  focus();
}

async function add(p: Suggestion): Promise<void> {
  const project = projects.get(p.topic) ?? "";
  const candidate = { title: p.title, authors: p.authors, venue: p.venue, year: p.year, link: p.link, pdfLink: p.pdfLink, source: "dblp" as const };
  const finish = async (a: Article) => {
    if (project) await commit({ kind: "assign", citekey: a.citekey, title: a.title, project, on: true });
    undo = null;
    doneOn = ASKED + p.topic;
    done = `Added ${a.citekey}${project ? ` to ${project}` : ""}. It is in Read next.`;
    await store.setState(p, "added");
    app.refresh();
  };
  // Added on another device since the page was drawn.
  const there = inLibrary([p]).get(normTitle(p.title));
  if (there) return redraw();
  // The citekey and the folder of the PDF need these: ask for what is missing.
  if (!p.authors.length || !p.year || (p.venue && !hasAcronym(p.venue))) return openAdd("", (a) => void finish(a), { candidate });
  const citekey = uniqueCitekey(makeCitekey(p.authors[0], p.year, p.title), (k) => lib().hasCitekey(k));
  await commit({
    kind: "add",
    article: { citekey, title: p.title, authors: p.authors, venue: p.venue, year: p.year, link: p.link, pdf_link: p.pdfLink, tags: [], read: TO_READ },
    date: today(),
  });
  await finish(lib().get(citekey, p.title)!);
}

// ---------- Display ----------

const button = (what: string, label: string, main = false, extra = "") => `<button type="button" class="small ${main ? "" : "ghost"}" data-sug="${what}" ${extra}>${label}</button>`;
const link = (url: string, label: string) => (url ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${label}</a>` : "");

function paperHtml(p: Suggestion, known: Article | undefined): string {
  const n = shown.push(p) - 1;
  const reading = abstracts.has(normTitle(p.title));
  return `<li data-n="${n}">
    <span class="title">${esc(p.title)}</span>
    ${paperMeta(known ?? p, known?.citekey)}
    ${p.why ? `<p>${esc(p.why)}</p>` : ""}
    ${p.abstract && reading ? `<p class="muted">${esc(p.abstract)}</p>` : ""}
    <div class="row wrap">
      ${known ? `<span class="known">In your library</span>${button("note", "Open its note")}` : button("add", "Add to library", true)}
      ${known ? "" : p.state === "later" ? button("new", "Kept for later ✓", false, 'title="Don\'t keep it for later"') : button("later", "Keep for later")}
      ${button("dismissed", "Dismiss")}
      ${p.abstract ? button("abstract", reading ? "Hide abstract" : "Abstract", false, `aria-expanded="${reading}"`) : ""}
      ${link(p.link, "Paper page")}${link(p.pdfLink, "PDF")}
    </div>
  </li>`;
}

/** 0: to decide on, 1: kept for later, 2: in the library already. */
const rankIn = (known: Map<string, Article>) => (p: Suggestion) => (known.has(normTitle(p.title)) ? 2 : p.state === "later" ? 1 : 0);

const doneHtml = () => (done && doneOn === (app.openTopic ?? "") ? `<p role="status">${esc(done)} ${undo ? button("undo", "Undo") : ""}</p>` : "");
const problemHtml = () =>
  store.problem ? `<p class="warn">Suggestions are only saved on this device for now: ${esc(store.problem)} ${button("sync", "Try again")}</p>` : "";

/** The page of a question. */
export function questionHtml(question: string): string {
  const list = store.open().filter((p) => p.topic === question);
  const known = inLibrary(list);
  const rank = rankIn(known);
  shown = [];
  const all = lib().projects();
  const into = projects.get(question) ?? "";
  return `<button type="button" class="small ghost" data-topic="">‹ Scratch</button>
    <section id="question">
    <div class="topic-head"><h2>${esc(question)}</h2>${list.length > 1 ? button("clear", "Dismiss the rest", false, `data-of="${esc(question)}"`) : ""}</div>
    <p class="muted">${list.length ? "Papers found for you. They aren't in your library until you add them." : "Nothing is left to decide here, so its card is gone from Scratch."}</p>
    ${doneHtml()}${problemHtml()}
    ${
      all.length && list.some((p) => rank(p) < 2)
        ? `<label class="muted">Papers you add go in <select data-sug-project="${esc(question)}"><option value="">no project</option>${all
            .map((p) => `<option ${p.name === into ? "selected" : ""}>${esc(p.name)}</option>`)
            .join("")}</select></label>`
        : ""
    }
    <ul>${[...list].sort((a, b) => rank(a) - rank(b)).map((p) => paperHtml(p, known.get(normTitle(p.title)))).join("")}</ul>
    </section>`;
}

/** Goes down to the section, which can be far below the PDFs. */
export function suggestionsLink(): string {
  const n = newSuggestions();
  return n ? button("go", `${n} new suggestion${n === 1 ? "" : "s"} ↓`) : "";
}

/** A folder with sheets of paper in it. */
const FOLDER = `<svg class="folder" aria-hidden="true" viewBox="0 0 64 52"><path class="back" d="M4 8a5 5 0 0 1 5-5h14l6 6h26a5 5 0 0 1 5 5v30H4z"/><path class="sheet" d="M11 7h42v20H11z"/><path class="lines" d="M16 11.5h22M16 15.5h32"/><path d="M4 23a4 4 0 0 1 4-4h48a4 4 0 0 1 4 4v21a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5z"/></svg>`;

/** The section of the Scratch page: a card per question, and one to add a list. */
export function suggestionsHtml(): string {
  const list = store.open();
  const rank = rankIn(inLibrary(list));
  const asked = new Map<string, Suggestion[]>();
  for (const p of list) asked.set(p.topic, [...(asked.get(p.topic) ?? []), p]);
  // The last list first.
  const last = (l: Suggestion[]) => l.reduce((d, p) => (p.date > d ? p.date : d), "");
  const cards = [...asked]
    .sort((a, b) => last(b[1]).localeCompare(last(a[1])))
    .map(([question, l]) => {
      const count = [0, 1, 2].map((r) => l.filter((p) => rank(p) === r).length);
      const says = [count[0] && `${count[0]} new`, count[1] && `${count[1]} for later`, count[2] && `${count[2]} in your library`].filter(Boolean).join(", ");
      return `<li class="tile"><button type="button" class="tile-open" data-sug="open" data-of="${esc(question)}" title="${esc(question)}">
        <span class="tile-picture">${FOLDER}</span><span class="title">${esc(question)}</span><span class="meta">${says}</span></button></li>`;
    });
  return `<section id="suggestions" aria-label="Suggestions">
    <h3>Suggestions</h3>
    <p class="muted">Papers found for you, by question. They aren't in your library until you add them.</p>
    ${doneHtml()}${problemHtml()}
    <ul class="tiles">${cards.join("")}
      <li class="tile"><label class="tile-open add-list"><span class="tile-picture"><span class="plus-card" aria-hidden="true">+</span></span><span class="title">Add a list</span>
        <span class="meta">Choose the file, or drop it here</span><input type="file" accept="application/json,.json" multiple /></label></li></ul>
  </section>`;
}
