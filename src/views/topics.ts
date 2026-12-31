// The page of a topic: a folder of PDFs/_Scratch with PDFs found on a subject, kept
// for later. It lists the PDFs still there, and the papers already added from it
// (those tagged with the topic's name).

import { $, app, esc, lib, online } from "../app";
import type { Article } from "../db";
import { scratchFolder, topicTag } from "../scratch";
import { allTopics, dismiss, inboxHooks, itemsOf, lastDone, moveTo, openInbox, paperMeta, recall, receive, refreshInbox, remove, topicSelect, type Item } from "./inbox";

/** Papers of the library to list; the rest are a search away. */
const LIMIT = 100;

let shown: Item[] = [];
let papers: Article[] = [];
let drawn = "";
let counts = "";
/** lastDone when the topic was opened: only what happened since is shown. */
let doneBefore = "";

export function initTopics(): void {
  app.showTopic = showTopic;
  inboxHooks.changed = changed;
  $("topic").addEventListener("click", (e) => void onClick(e));
  $("topic").addEventListener("change", (e) => {
    const el = e.target as HTMLElement;
    if (el instanceof HTMLInputElement && el.type === "file") {
      const files = [...(el.files ?? [])];
      el.value = "";
      if (files.length) void receive(files, app.openTopic ?? "");
    } else if (el instanceof HTMLSelectElement) {
      const item = itemAt(el);
      if (item) void moveTo(item, el.value);
    }
  });
}

function showTopic(topic: string | null): void {
  app.showToday(false);
  app.showWriting(null);
  app.showCalendar(false);
  if (app.openReviews) app.showReviews(false);
  const opened = topic !== app.openTopic;
  app.openTopic = topic;
  $("library").classList.toggle("on-topic", topic !== null);
  if (opened) doneBefore = lastDone;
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

const itemAt = (el: HTMLElement): Item | undefined => shown[Number(el.closest<HTMLElement>("li[data-item]")?.dataset.item)];

async function onClick(e: Event): Promise<void> {
  const b = (e.target as HTMLElement).closest<HTMLElement>("[data-act]");
  if (!b || app.openTopic === null) return;
  if (b.dataset.act === "find-all") return openInbox(app.openTopic);
  const paper = papers[Number(b.closest<HTMLElement>("li[data-paper]")?.dataset.paper)];
  if (paper) {
    if (b.dataset.act === "note") await (await import("../notepopup")).openNotePopup(paper);
    if (b.dataset.act === "open") await (await import("../reader")).openPaper(paper);
    return;
  }
  const item = itemAt(b);
  if (!item) return;
  if (b.dataset.act === "open") await (await import("../viewer")).previewPdf(item.file.path, titleOf(item), () => {});
  if (b.dataset.act === "find") await openInbox(item.topic, item);
  if (b.dataset.act === "dismiss") dismiss(item);
  if (b.dataset.act === "remove") await remove(item);
}

const titleOf = (i: Item) =>
  (i.match?.sure && i.match.article.title) || i.chosen?.title || i.page?.title || i.file.name.replace(/\.pdf$/i, "");

const button = (act: string, label: string, ghost = true) =>
  `<button type="button" class="small ${ghost ? "ghost" : ""}" data-act="${act}">${label}</button>`;

function itemHtml(i: Item, n: number): string {
  const inside = i.file.path.slice(`${scratchFolder()}/${i.topic && `${i.topic}/`}`.length) || i.file.name;
  const known = i.match?.sure ? i.match.article : null;
  const busy = i.state === "working" || !i.file.path;
  return `<li data-item="${n}">
    ${busy ? `<span class="title">${esc(titleOf(i))}</span>` : `<button type="button" class="title" data-act="open">${esc(titleOf(i))}</button>`}
    ${i.chosen && !known ? paperMeta(i.chosen) : ""}
    <span class="meta">${esc(inside)}</span>
    ${known ? `<p class="muted"><span class="known">Already in your library</span> as <code>${esc(known.citekey)}</code></p>` : ""}
    ${i.message ? `<p class="${i.state === "working" ? "muted" : "warn"}">${esc(i.message)}</p>` : ""}
    ${busy ? (i.state === "error" ? `<div class="row">${button("dismiss", "OK")}</div>` : "") : `<div class="row wrap">${button("find", known || i.chosen ? "Add to library" : "Find its paper", false)}${topicSelect(i)}${button("remove", "Delete")}</div>`}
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
  const html = `
    <h2>${esc(topic || "Scratch")}</h2>
    <p class="muted">${
      topic
        ? `Drop PDFs here to keep them in <code>${esc(scratchFolder())}/${esc(topic)}</code>. They only join your library when you add them.`
        : "PDFs waiting to be added to your library. Drop more anywhere in the app. To keep some on a subject for later, make a topic with + next to Scratch."
    }</p>
    <div class="row wrap">
      <label class="small button ghost">Choose PDFs<input type="file" accept="application/pdf,.pdf" multiple hidden /></label>
      ${shown.length > 1 ? button("find-all", topic ? "Find all their papers" : "Go through them all") : ""}
    </div>
    ${lastDone && lastDone !== doneBefore ? `<p class="muted" role="status">${esc(lastDone)}</p>` : ""}
    <h3>${topic ? "Kept here" : "Waiting"} (${shown.length})</h3>
    ${shown.length ? `<ul>${shown.map(itemHtml).join("")}</ul>` : `<p class="muted">No PDFs yet.</p>`}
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
  $("topic").innerHTML = html;
}
