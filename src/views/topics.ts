// Scratch, laid out like a folder in the Finder: the topics (folders of PDFs/_Scratch) and the PDFs in none.
// The page of a topic has its PDFs, kept for later, and the papers already added from it (those tagged with
// the topic's name). A PDF is moved by dragging it onto a folder, or from its menu.

import { $, app, esc, lib, online } from "../app";
import type { Article } from "../db";
import { fillPicture, pictureOf } from "../pagepictures";
import { topicTag } from "../scratch";
import { initSuggestions, questionHtml, questionOf, suggestionsHtml } from "./suggestions";
import { addTopic, allTopics, dismiss, inboxHooks, itemsOf, lastDone, moveTo, openInbox, paperMeta, recall, receive, refreshInbox, remove, titleOf, topicSelect, openItem, type Item } from "./inbox";

/** Papers of the library to list; the rest are a search away. */
const LIMIT = 100;

let shown: Item[] = [];
let papers: Article[] = [];
let drawn = "";
let counts = "";
/** lastDone when the topic was opened: only what happened since is shown. */
let doneBefore = "";
/** The PDF whose menu is open. */
let menu: Item | null = null;
/** The field for the name of a new folder is open. */
let naming = false;
/** The PDF being dragged onto a folder. */
let dragged: Item | null = null;

export function initTopics(): void {
  app.showTopic = showTopic;
  inboxHooks.changed = changed;
  $("topic").addEventListener("click", (e) => void onClick(e));
  $("topic").addEventListener("change", (e) => {
    const el = e.target as HTMLElement;
    if (el instanceof HTMLInputElement && el.type === "file") {
      const files = [...(el.files ?? [])];
      el.value = "";
      if (files.length) void receive(files, questionOf(app.openTopic) === null ? app.openTopic ?? "" : "");
    } else if (el instanceof HTMLSelectElement) {
      const item = itemAt(el);
      menu = null;
      if (item) void moveTo(item, el.value);
    }
  });
  $("topic").addEventListener("submit", (e) => {
    e.preventDefault();
    void createTopic((e.target as HTMLFormElement).querySelector("input")!.value.trim());
  });
  $("topic").addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || (!menu && !naming)) return;
    const n = menu ? shown.indexOf(menu) : -1;
    closeMenus();
    $("topic").querySelector<HTMLElement>(n < 0 ? "[data-act=folder]" : `li[data-item="${n}"] [data-act=menu]`)?.focus();
  });
  document.addEventListener("pointerdown", (e) => {
    if (menu && !(e.target as Element).closest?.(".tile-menu, [data-act=menu]")) closeMenus();
  });
  initDragging();
  initSuggestions(render);
}

function closeMenus(): void {
  menu = null;
  naming = false;
  render();
}

async function createTopic(name: string): Promise<void> {
  if (!name) return;
  naming = false;
  try {
    await addTopic(name);
  } catch (err) {
    alert(`The folder wasn't created: ${(err as Error).message}`);
  }
  render();
}

/** Drag a PDF onto a folder, or onto Scratch in the sidebar or over the page to take it out of its topic. */
function initDragging(): void {
  let over: HTMLElement | null = null;
  const mark = (el: HTMLElement | null) => {
    over?.classList.remove("over");
    over = el;
    over?.classList.add("over");
  };
  const folderAt = (e: DragEvent) => {
    const el = (e.target as Element | null)?.closest?.<HTMLElement>("[data-topic]") ?? null;
    return el && el.dataset.topic !== dragged?.topic ? el : null;
  };
  $("topic").addEventListener("dragstart", (e) => {
    dragged = itemAt(e.target as HTMLElement) ?? null;
    if (!dragged) return;
    e.dataTransfer!.setData("text/plain", dragged.file.name);
    e.dataTransfer!.effectAllowed = "move";
  });
  document.addEventListener("dragover", (e) => {
    if (!dragged) return;
    const el = folderAt(e);
    if (el !== over) mark(el);
    if (!el) return;
    e.preventDefault();
    e.dataTransfer!.dropEffect = "move";
  });
  document.addEventListener("drop", (e) => {
    const el = dragged && folderAt(e);
    if (!el || !dragged) return;
    e.preventDefault();
    void moveTo(dragged, el.dataset.topic!);
  });
  document.addEventListener("dragend", () => {
    dragged = null;
    mark(null);
  });
}

function showTopic(topic: string | null): void {
  app.showProject(null);
  app.showToday(false);
  app.showWriting(null);
  app.showCalendar(false);
  if (app.openReviews) app.showReviews(false);
  const opened = topic !== app.openTopic;
  app.openTopic = topic;
  $("library").classList.toggle("on-topic", topic !== null);
  if (opened) {
    doneBefore = lastDone;
    menu = null;
    naming = false;
  }
  render();
  app.navChanged();
  if (topic === null || !opened) return;
  window.scrollTo({ top: 0 });
  // PDFs may have been put in the folder on another device since.
  void refreshInbox().then(() => recall(topic));
}

/** The waiting PDFs changed: draw what shows them again, if it is different. */
function changed(): void {
  const now = JSON.stringify(["", ...allTopics()].map((t) => [t, itemsOf(t).length]));
  if (now !== counts) {
    counts = now;
    app.navChanged();
    app.todayChanged();
  }
  render();
}

const itemAt = (el: HTMLElement): Item | undefined => shown[Number(el.closest?.<HTMLElement>("li[data-item]")?.dataset.item)];

async function onClick(e: Event): Promise<void> {
  const folder = (e.target as HTMLElement).closest<HTMLElement>("[data-topic]");
  if (folder) return app.showTopic(folder.dataset.topic!);
  const b = (e.target as HTMLElement).closest<HTMLElement>("[data-act]");
  if (!b || app.openTopic === null) return;
  if (b.dataset.act === "folder") {
    naming = !naming;
    render();
    return $("topic").querySelector<HTMLElement>("form input")?.focus();
  }
  if (b.dataset.act === "find-all") return openInbox(app.openTopic);
  const paper = papers[Number(b.closest<HTMLElement>("li[data-paper]")?.dataset.paper)];
  if (paper) {
    if (b.dataset.act === "note") await (await import("../notepopup")).openNotePopup(paper);
    if (b.dataset.act === "open") await (await import("../reader")).openPaper(paper);
    return;
  }
  const item = itemAt(b);
  if (!item) return;
  if (b.dataset.act === "menu") {
    const n = shown.indexOf(item);
    menu = menu === item ? null : item;
    render();
    return $("topic").querySelector<HTMLElement>(`li[data-item="${n}"] ${menu ? ".tile-menu button" : "[data-act=menu]"}`)?.focus();
  }
  if (menu) closeMenus();
  if (b.dataset.act === "open") await openItem(item);
  if (b.dataset.act === "find") await openInbox(item.topic, item);
  if (b.dataset.act === "dismiss") dismiss(item);
  if (b.dataset.act === "remove") await remove(item);
}

const button = (act: string, label: string, ghost = true) =>
  `<button type="button" class="small ${ghost ? "ghost" : ""}" data-act="${act}">${label}</button>`;

/** Loose papers, for a topic. The cards of suggestions are the ones that look like folders. */
const PAPERS = `<svg class="papers" aria-hidden="true" viewBox="0 0 84 84">${[
  ["rotate(-11 42 46)", ""],
  ["rotate(8 42 46)", ""],
  ["rotate(-2 42 46)", '<path class="heading" d="M27 25h20"/><path d="M27 32h30M27 37h30M27 42h24M27 50h30M27 55h30M27 60h17"/>'],
]
  .map(([turn, lines]) => `<g transform="${turn}"><rect x="20" y="15" width="44" height="58" rx="2"/>${lines}</g>`)
  .join("")}</svg>`;

function folderHtml(topic: string): string {
  const n = itemsOf(topic).length;
  return `<li class="tile"><button type="button" class="tile-open" data-topic="${esc(topic)}" title="${esc(topic)}">
    <span class="tile-picture">${PAPERS}</span><span class="title">${esc(topic)}</span><span class="meta">${n} PDF${n === 1 ? "" : "s"}</span></button></li>`;
}

function itemHtml(i: Item, n: number): string {
  const known = i.match?.sure ? i.match.article : null;
  const busy = i.state === "working" || !i.file.path;
  const title = titleOf(i);
  const src = pictureOf(i.file);
  const inside = `<span class="tile-picture"><img alt="" draggable="false" ${src ? `src="${esc(src)}"` : ""} /></span><span class="title">${esc(title)}</span>`;
  // A name of its own says more than the title when both are known.
  const name = title === i.file.name.replace(/\.pdf$/i, "") ? "" : i.file.name;
  return `<li class="tile" data-item="${n}" ${busy ? "" : 'draggable="true"'}>
    ${busy ? `<div class="tile-open">${inside}</div>` : `<button type="button" class="tile-open" data-act="open" title="${esc([title, name].filter(Boolean).join("\n"))}">${inside}</button>`}
    ${known ? `<span class="meta known">In your library</span>` : ""}
    ${i.message ? `<span class="meta ${i.state === "working" ? "" : "problem"}">${esc(i.message)}</span>` : ""}
    ${
      busy
        ? i.state === "error" ? button("dismiss", "OK") : ""
        : `<button type="button" class="small ghost tile-more" data-act="menu" aria-label="Actions for ${esc(title)}" aria-expanded="${menu === i}">⋯</button>`
    }
    ${menu === i && !busy ? `<div class="tile-menu">${button("find", known || i.chosen ? "Add to library" : "Find its paper")}${topicSelect(i)}${button("remove", "Delete")}</div>` : ""}
  </li>`;
}

const paperHtml = (a: Article, n: number) => `<li data-paper="${n}">
    <button type="button" class="title" data-act="note">${esc(a.title)}</button>
    ${paperMeta(a, a.citekey)}
    ${a.pdf_path ? `<div class="row wrap">${button("open", "Open PDF")}</div>` : ""}
  </li>`;

function render(): void {
  const topic = app.openTopic;
  if (topic === null || !online()) return;
  shown = itemsOf(topic);
  // Without a topic: the PDFs waiting to be added.
  const tag = topic && topicTag(topic);
  const found = tag ? lib().find({ tag, limit: LIMIT }) : { papers: [], total: 0 };
  papers = found.papers;
  const { total } = found;
  const folders = topic ? [] : allTopics();
  const question = questionOf(topic);
  const html = question !== null ? questionHtml(question) : `
    ${topic ? `<button type="button" class="small ghost" data-topic="">‹ Scratch</button>` : ""}
    ${topic ? "" : `<h2>Scratch</h2>${suggestionsHtml()}`}
    <div class="topic-head">${topic ? `<h2>${esc(topic)}</h2>` : "<h3>PDFs</h3>"}
      ${topic ? "" : button("folder", "+ Folder")}
      <label class="small button ghost">Choose PDFs<input type="file" accept="application/pdf,.pdf" multiple hidden /></label>
      ${shown.length > 1 ? button("find-all", topic ? "Find all their papers" : "Go through the loose PDFs") : ""}
    </div>
    ${naming ? `<form class="row"><input placeholder="Folder name" aria-label="Folder name" required /><button class="small">Create</button></form>` : ""}
    <p class="muted">${
      topic
        ? "PDFs kept for later. They only join your library when you add them."
        : "PDFs that aren't in your library. Drop more here or on a folder, and drag a PDF onto a folder to file it."
    }</p>
    ${lastDone && lastDone !== doneBefore ? `<p class="muted" role="status">${esc(lastDone)}</p>` : ""}
    ${folders.length || shown.length ? `<ul class="tiles">${folders.map(folderHtml).join("")}${shown.map(itemHtml).join("")}</ul>` : `<p class="muted">No PDFs yet.</p>`}
    ${
      total
        ? `<h3>In your library, tagged “${esc(tag)}” (${total.toLocaleString()})</h3>
           ${total > papers.length ? `<p class="muted">Showing the newest ${papers.length}.</p>` : ""}
           <ul>${papers.map(paperHtml).join("")}</ul>`
        : ""
    }`;
  // Drawing the same again would close a menu that is open.
  if (html === drawn) return;
  drawn = html;
  // Keep a name being typed.
  const typed = $("topic").querySelector<HTMLInputElement>("form input");
  $("topic").innerHTML = html;
  const field = $("topic").querySelector<HTMLInputElement>("form input");
  if (typed && field) {
    field.value = typed.value;
    field.focus();
  }
  $("topic").querySelectorAll<HTMLElement>("li[data-item]").forEach((li) => fillPicture(li.querySelector("img")!, itemAt(li)!.file));
}
