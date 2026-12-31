// Suggestions: papers found for the user. The Scratch page has a card for each question that was
// asked and for each daily list, and a card opens a page with its papers.
// Nothing here is in the library until it is added.

import { $, app, commit, esc, lib, readFile, showPanel, today } from "../app";
import { makeCitekey, uniqueCitekey } from "../citekey";
import { normTitle, TO_READ, type Article } from "../db";
import * as store from "../suggestions";
import type { Suggestion } from "../suggestions";
import { dayText } from "../dailynote";
import { hasAcronym, shortVenue } from "../venues";
import { openAdd } from "./add";
import { paperMeta } from "./inbox";

/**
 * In app.openTopic, what tells the page of a question from the folders of _Scratch.
 * OneDrive has no folders with this character.
 */
const ASKED = "?";
export const questionOf = (topic: string | null) => (topic?.startsWith(ASKED) ? topic.slice(ASKED.length) : null);

const DAILY = "daily:";
/** The card a paper is on: that of its day, or of its question. */
const cardOf = (p: Suggestion) => (p.daily ? DAILY + p.daily : p.topic);
const dayOf = (card: string) => (card.startsWith(DAILY) ? card.slice(DAILY.length) : null);

/** The papers whose abstract is shown. */
const abstracts = new Set<string>();
/** The project new papers of a card go in. */
const projects = new Map<string, string>();
/** What the buttons on screen are about. */
let shown: Suggestion[] = [];
/** What the last action did, and how to take it back. */
let done = "";
/** The page that is said on. */
let doneOn = "";
let undo: Suggestion[] = [];
/** Dismissed papers that are in the list just opened. */
let back: Suggestion[] = [];
let redraw = () => {};

const same = (a: { title: string }, b: { title: string }) => normTitle(a.title) === normTitle(b.title);

export function initSuggestions(draw: () => void): void {
  redraw = draw;
  store.hooks.changed = () => {
    draw();
    app.navChanged();
    app.todayChanged();
  };
  $("today").addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>("[data-sug]");
    if (b) void actToday(b).catch((err: Error) => alert(`That didn't work: ${err.message}`));
  });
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

const papersText = (n: number) => `${n} paper${n === 1 ? "" : "s"}`;

/** Say what was done, on the page where it was. */
function say(page: string, text: string, before: Suggestion[] = [], again: Suggestion[] = []): void {
  doneOn = page;
  done = text;
  undo = before;
  back = again;
}

/** Take in lists of suggestions that were dropped or chosen. */
export async function receiveLists(files: File[]): Promise<void> {
  const said: string[] = [];
  const cards = new Set<string>();
  const again: Suggestion[] = [];
  for (const f of files) {
    try {
      const list = await store.read(f.name, await readFile(f));
      const known = inLibrary(list);
      const fresh = list.filter((p) => !store.find(p));
      const gone = list.filter((p) => {
        const state = store.find(p)?.state;
        return state === "dismissed" || (state === "added" && !known.has(normTitle(p.title)));
      });
      // Opening a list again that has nothing new can only mean that its papers are wanted back.
      const put = fresh.length ? fresh : gone;
      await store.put(put);
      put.forEach((p) => cards.add(cardOf(p)));
      if (fresh.length) {
        again.push(...gone);
        said.push(`${papersText(fresh.length)} added to your suggestions.${gone.length ? ` ${papersText(gone.length)} you dismissed before ${gone.length === 1 ? "was" : "were"} left out.` : ""}`);
      } else if (gone.length) said.push(`${papersText(gone.length)} you had dismissed ${gone.length === 1 ? "is" : "are"} back.`);
      else {
        list.forEach((p) => store.open().includes(store.find(p)!) && cards.add(cardOf(store.find(p)!)));
        said.push(`Nothing new in ${f.name}: its papers are in your suggestions or your library already.`);
      }
    } catch (err) {
      said.push((err as Error).message);
    }
  }
  showPanel(null);
  say(cards.size === 1 ? ASKED + [...cards][0] : "", said.join(" "), [], again);
  app.showTopic(doneOn);
  redraw();
}

/** Show a suggestion on the page of its card. */
export function showSuggestion(p: Suggestion): void {
  app.showTopic(ASKED + cardOf(p));
  $("topic").querySelector(`li[data-n="${shown.findIndex((x) => same(x, p))}"]`)?.scrollIntoView({ block: "center" });
}

async function act(b: HTMLElement): Promise<void> {
  const what = b.dataset.sug!;
  if (what === "undo") {
    const list = undo;
    say("", "");
    return store.put(list);
  }
  if (what === "sync") return store.sync();
  if (what === "back") {
    const list = back;
    say(app.openTopic ?? "", `${papersText(list.length)} brought back.`);
    return store.put(list);
  }
  if (what === "open") return app.showTopic(ASKED + b.dataset.of!);
  if (what === "clear") {
    const left = store.open().filter((p) => cardOf(p) === b.dataset.of);
    say("", `Dismissed ${papersText(left.length)}.`, left);
    await store.put(left.map((p) => ({ ...p, state: "dismissed" as const })));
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
  if (what === "new") say("", "");
  else say(app.openTopic ?? "", what === "later" ? `Kept “${p.title}” for later.` : `Dismissed “${p.title}”.`, [p]);
  await store.setState(p, what as store.State);
  focus();
}

/** `page` is where to say that it was added. */
async function add(p: Suggestion, page = ASKED + cardOf(p)): Promise<void> {
  const project = projects.get(cardOf(p)) ?? "";
  const candidate = { title: p.title, authors: p.authors, venue: p.venue, year: p.year, link: p.link, pdfLink: p.pdfLink, source: "dblp" as const };
  const finish = async (a: Article) => {
    if (project) await commit({ kind: "assign", citekey: a.citekey, title: a.title, project, on: true });
    say(page, `Added ${a.citekey}${project ? ` to ${project}` : ""}. It is in Read next.`);
    await store.setState(p, "added");
    app.refresh();
  };
  // Added on another device since the page was drawn.
  const there = inLibrary([p]).get(normTitle(p.title));
  if (there) return store.hooks.changed();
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
    ${p.daily && p.topic ? `<div class="chips"><span class="chip">${esc(p.topic)}</span></div>` : ""}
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

const doneHtml = (page = app.openTopic ?? "") => (done && doneOn === page ? `<p role="status">${esc(done)} ${undo.length ? button("undo", "Undo") : ""}${back.length ? button("back", back.length === 1 ? "Bring it back" : "Bring them back") : ""}</p>` : "");
const problemHtml = () =>
  store.problem ? `<p class="warn">Suggestions are only saved on this device for now: ${esc(store.problem)} ${button("sync", "Try again")}</p>` : "";

/** The page of a question or a day. */
export function questionHtml(question: string): string {
  const list = store.open().filter((p) => cardOf(p) === question);
  const day = dayOf(question);
  const known = inLibrary(list);
  const rank = rankIn(known);
  shown = [];
  const all = lib().projects();
  const into = projects.get(question) ?? "";
  return `<button type="button" class="small ghost" data-topic="">‹ Scratch</button>
    <section id="question">
    <div class="topic-head"><h2>${day ? `Daily suggestions, ${esc(dayText(day))}` : esc(question)}</h2>${list.length > 1 ? button("clear", "Dismiss the rest", false, `data-of="${esc(question)}"`) : ""}</div>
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

/** A folder with sheets of paper in it. */
const FOLDER = `<svg class="folder" aria-hidden="true" viewBox="0 0 64 52"><path class="back" d="M4 8a5 5 0 0 1 5-5h14l6 6h26a5 5 0 0 1 5 5v30H4z"/><path class="sheet" d="M11 7h42v20H11z"/><path class="lines" d="M16 11.5h22M16 15.5h32"/><path d="M4 23a4 4 0 0 1 4-4h48a4 4 0 0 1 4 4v21a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5z"/></svg>`;

/** A page of a calendar, for a daily list. */
function calendarPage(day: string): string {
  const month = new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", timeZone: "UTC" });
  return `<svg class="day" aria-hidden="true" viewBox="0 0 64 60"><rect class="leaf" x="7" y="6" width="50" height="50" rx="5"/><path class="band" d="M7 21V11a5 5 0 0 1 5-5h40a5 5 0 0 1 5 5v10z"/><path class="rings" d="M19 2v7M45 2v7"/><text class="month" x="32" y="17.5">${esc(month)}</text><text class="number" x="32" y="46">${Number(day.slice(8))}</text></svg>`;
}

/** The section of the Scratch page: a card per question, and one to add a list. */
export function suggestionsHtml(): string {
  const list = store.open();
  const rank = rankIn(inLibrary(list));
  const asked = new Map<string, Suggestion[]>();
  for (const p of list) asked.set(cardOf(p), [...(asked.get(cardOf(p)) ?? []), p]);
  // The daily lists, then the questions; the last one first.
  const last = (l: Suggestion[]) => l.reduce((d, p) => (p.date > d ? p.date : d), "");
  const order = (card: string, l: Suggestion[]) => (dayOf(card) ? `1 ${card}` : `0 ${last(l)}`);
  const cards = [...asked]
    .sort((a, b) => order(...b).localeCompare(order(...a)))
    .map(([question, l]) => {
      const count = [0, 1, 2].map((r) => l.filter((p) => rank(p) === r).length);
      const says = [count[0] && `${count[0]} new`, count[1] && `${count[1]} for later`, count[2] && `${count[2]} in your library`].filter(Boolean).join(", ");
      const day = dayOf(question);
      const title = day ? dayText(day) : question;
      return `<li class="tile"><button type="button" class="tile-open" data-sug="open" data-of="${esc(question)}" title="${esc(title)}">
        <span class="tile-picture">${day ? calendarPage(day) : FOLDER}</span><span class="title">${esc(title)}</span><span class="meta">${day ? "Daily: " : ""}${says}</span></button></li>`;
    });
  return `<section id="suggestions" aria-label="Suggestions">
    <h3>Suggestions</h3>
    <p class="muted">Papers found for you, by question or by day. They aren't in your library until you add them.</p>
    ${doneHtml()}${problemHtml()}
    <ul class="tiles">${cards.join("")}
      <li class="tile"><label class="tile-open add-list"><span class="tile-picture"><span class="plus-card" aria-hidden="true">+</span></span><span class="title">Add a list</span>
        <span class="meta">Choose the file, or drop it here</span><input type="file" accept="application/json,.json" multiple /></label></li></ul>
  </section>`;
}

// ---------- On the Today page ----------

const TODAY = "today";
const FEW = 3;
let onToday: Suggestion[] = [];

/** The papers of the daily lists that aren't decided on, the last day first, to go under Read next. */
export function dailyHtml(): string {
  const list = store.open().filter((p) => p.daily && p.state === "new");
  const known = inLibrary(list);
  const left = list.filter((p) => !known.has(normTitle(p.title))).sort((a, b) => b.daily.localeCompare(a.daily));
  onToday = left.slice(0, FEW);
  const said = doneHtml(TODAY);
  if (!left.length && !said) return "";
  const day = left[0]?.daily;
  // With several days left, their cards are on Scratch.
  const oneDay = left.every((p) => p.daily === day);
  return `<div class="today-title today-daily"><h3>Daily suggestions${left.length ? ` <span class="muted">${left.length} new</span>` : ""}</h3>
      ${left.length ? `<button type="button" class="link" data-sug="all" data-of="${oneDay ? esc(DAILY + day) : ""}">See ${left.length > FEW ? `all ${left.length}` : "why"}</button>` : ""}</div>
    ${said}
    ${left.length ? "" : `<p class="muted">You've gone through them all.</p>`}
    <ul class="queue suggested">${onToday
      .map(
        (p, n) => `<li data-suggested="${n}">
        <button type="button" class="paper" data-sug="see" title="${esc(p.why || p.title)}"><span class="title">${esc(p.title)}</span><span class="meta">${[p.topic, [shortVenue(p.venue), p.year || ""].filter(Boolean).join(" ")].filter(Boolean).map(esc).join(" · ")}</span></button>
        ${button("add", "Add", false, 'title="Add to library, to read"')}${button("dismissed", "✕", false, 'title="Dismiss" aria-label="Dismiss"')}</li>`,
      )
      .join("")}</ul>`;
}

async function actToday(b: HTMLElement): Promise<void> {
  const what = b.dataset.sug!;
  if (what === "undo") return act(b);
  if (what === "all") return app.showTopic(b.dataset.of ? ASKED + b.dataset.of : "");
  const n = Number(b.closest<HTMLElement>("[data-suggested]")!.dataset.suggested);
  const p = onToday[n];
  if (what === "see") return showSuggestion(p);
  if (what === "add") await add(p, TODAY);
  else {
    say(TODAY, `Dismissed “${p.title}”.`, [p]);
    await store.setState(p, "dismissed");
  }
  // The next paper takes its place.
  $("today").querySelector<HTMLElement>(`[data-suggested="${n}"] [data-sug=${what}]`)?.focus();
}
