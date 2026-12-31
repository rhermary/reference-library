// The Suggestions section of the Scratch page: papers found for the user, by what was asked for.
// Nothing here is in the library until it is added.

import { $, app, commit, esc, lib, readFile, showPanel, today } from "../app";
import { makeCitekey, uniqueCitekey } from "../citekey";
import { normTitle, TO_READ, type Article } from "../db";
import * as store from "../suggestions";
import type { Suggestion } from "../suggestions";
import { hasAcronym } from "../venues";
import { openAdd } from "./add";
import { paperMeta } from "./inbox";

/** The topics that are unfolded, and the papers whose abstract is. */
const unfolded = new Set<string>();
const abstracts = new Set<string>();
/** The project new papers of a topic go in. */
const projects = new Map<string, string>();
/** What the buttons on screen are about. */
let shown: Suggestion[] = [];
/** What the last action did, and how to take it back. */
let done = "";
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
  for (const f of files) {
    try {
      const { topics, added, known } = await store.receive(f.name, await readFile(f));
      topics.forEach((t) => unfolded.add(t));
      const before = known ? `${known} suggested before ${known === 1 ? "was" : "were"} left as ${known === 1 ? "it is" : "they are"}` : "";
      said.push(added ? `${added} paper${added === 1 ? "" : "s"} added to your suggestions${before && `; ${before}`}.` : `Nothing new: ${before}.`);
    } catch (err) {
      said.push((err as Error).message);
    }
  }
  done = said.join(" ");
  undo = null;
  showPanel(null);
  app.showTopic("");
  redraw();
  $("suggestions").scrollIntoView();
}

/** Show a suggestion on the Scratch page. */
export function showSuggestion(p: Suggestion): void {
  unfolded.add(p.topic);
  app.showTopic("");
  redraw();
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
  if (what === "fold") {
    const topic = b.dataset.of!;
    if (!unfolded.delete(topic)) unfolded.add(topic);
    redraw();
    return [...$("topic").querySelectorAll<HTMLElement>("[data-sug=fold]")].find((x) => x.dataset.of === topic)?.focus();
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

function topicHtml(topic: string, list: Suggestion[], known: Map<string, Article>): string {
  const of = (p: Suggestion) => known.get(normTitle(p.title));
  // Undecided ones first, then those kept, then those that are in the library already.
  const rank = (p: Suggestion) => (of(p) ? 2 : p.state === "later" ? 1 : 0);
  const sorted = [...list].sort((a, b) => rank(a) - rank(b));
  const count = [0, 1, 2].map((r) => list.filter((p) => rank(p) === r).length);
  const says = [count[0] && `${count[0]} new`, count[1] && `${count[1]} for later`, count[2] && `${count[2]} in your library`].filter(Boolean).join(", ");
  const on = unfolded.has(topic);
  const all = lib().projects();
  const into = projects.get(topic) ?? "";
  return `<section class="suggested">
    <h4><button type="button" class="fold" data-sug="fold" data-of="${esc(topic)}" aria-expanded="${on}"><span aria-hidden="true">${on ? "▾" : "▸"}</span><span><span class="title">${esc(topic)}</span> <span class="muted">${says}</span></span></button></h4>
    ${
      on
        ? `${
            all.length && count[0] + count[1]
              ? `<label class="muted">Papers you add go in <select data-sug-project="${esc(topic)}"><option value="">no project</option>${all
                  .map((p) => `<option ${p.name === into ? "selected" : ""}>${esc(p.name)}</option>`)
                  .join("")}</select></label>`
              : ""
          }<ul>${sorted.map((p) => paperHtml(p, of(p))).join("")}</ul>`
        : ""
    }
  </section>`;
}

/** Goes down to the section, which can be far below the PDFs. */
export function suggestionsLink(): string {
  const n = newSuggestions();
  return n ? button("go", `${n} new suggestion${n === 1 ? "" : "s"} ↓`) : "";
}

/** The section, for the Scratch page. */
export function suggestionsHtml(): string {
  shown = [];
  const list = store.open();
  const known = inLibrary(list);
  // The last list first.
  const topics = new Map<string, Suggestion[]>();
  for (const p of list) topics.set(p.topic, [...(topics.get(p.topic) ?? []), p]);
  const last = (l: Suggestion[]) => l.reduce((d, p) => (p.date > d ? p.date : d), "");
  const sorted = [...topics].sort((a, b) => last(b[1]).localeCompare(last(a[1])));
  return `<section id="suggestions" aria-label="Suggestions">
    <div class="topic-head"><h3>Suggestions</h3>
      <label class="small button ghost">Open a list<input type="file" accept="application/json,.json" multiple hidden /></label></div>
    <p class="muted">Papers found for you. They aren't in your library until you add them.${list.length ? "" : " Drop a list of suggestions here, or open one."}</p>
    ${done ? `<p role="status">${esc(done)} ${undo ? button("undo", "Undo") : ""}</p>` : ""}
    ${store.problem ? `<p class="warn">Suggestions are only saved on this device for now: ${esc(store.problem)} ${button("sync", "Try again")}</p>` : ""}
    ${sorted.map(([topic, l]) => topicHtml(topic, l, known)).join("")}
  </section>`;
}
