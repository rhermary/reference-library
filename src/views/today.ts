// The page the app opens on: the paper being read, what to read next, what is due, and the note of the day.

import { isMarkup } from "../annotations";
import { $, app, commit, esc, lib, online } from "../app";
import { citeLabel } from "../cite";
import { localDay, utc, type CalendarEvent } from "../dates";
import { READ, SEP, type Article } from "../db";
import { findPicture, knownPicture } from "../lastpage";
import { renderMarkdown } from "../markdown";
import { loadNote } from "../notes";
import { dailyPath } from "../pages";
import { moveTo, readNext } from "../readnext";
import { shortVenue } from "../venues";
import { nextDeadlines, openDay } from "./calendar";
import { waiting } from "./inbox";
import { go } from "./nav";
import { filters } from "./sidebar";
import { dailyHtml } from "./suggestions";
import { openDaily } from "./writing";

const FEW = 5;
/** With daily suggestions under them, so that both are in sight. */
const FEWER = 3;
const DATES = 4;

let queue: Article[] = [];
let current: Article | undefined;
let all = false;
let ordering = false;
let deadlines: CalendarEvent[] = [];
let looked = false;
let shownNote = "";

export function initToday(): void {
  app.showToday = showToday;
  app.todayChanged = renderToday;
  $("today").innerHTML = `
    <div class="today-head">
      <div><h2>Today</h2><p class="muted"></p></div>
      <form role="search"><input id="today-q" type="search" placeholder="Search the library…" aria-label="Search the library" /></form>
    </div>
    <div class="today-grid">
      <section id="today-reading" class="card" aria-label="Continue reading"></section>
      <section id="today-coming" class="card" aria-label="Coming up"></section>
      <section id="today-next" aria-label="Read next"></section>
      <section id="today-note" class="card" aria-label="Note of the day"></section>
    </div>`;
  $("today").querySelector("form")!.onsubmit = (e) => {
    e.preventDefault();
    const q = $<HTMLInputElement>("today-q");
    $<HTMLInputElement>("q").value = q.value;
    q.value = "";
    Object.assign(filters, { read: null, project: null, venue: null, year: null, tag: null, pdf: null });
    go("library");
    app.refresh();
  };
  $("today").addEventListener("click", (e) => void onClick(e));
  // It may be another day, or the note was written on another device.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") renderToday();
  });
}

function showToday(on: boolean): void {
  if (on === app.openToday) return;
  app.openToday = on;
  $("library").classList.toggle("on-today", on);
  app.navChanged();
  if (!on) return;
  renderToday();
  window.scrollTo({ top: 0 });
}

const meta = (a: Article) =>
  [citeLabel(a).replace(/, \d+$/, ""), [shortVenue(a.venue), a.year].filter(Boolean).join(" "), (a.projects ?? "").split(SEP).filter(Boolean)[0]].filter(Boolean).map(esc).join(" · ");

/** Draw the page again, if it is open. */
export function renderToday(): void {
  if (!app.openToday) return;
  $("today").querySelector(".today-head p")!.textContent = new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" });
  renderReading();
  renderNext();
  renderComing();
  $("today-note").hidden = !online();
  if (online()) void renderNote();
  if (!looked) {
    looked = true;
    void nextDeadlines(DATES)
      .then((list) => {
        deadlines = list;
        if (app.openToday) renderComing();
      })
      .catch(() => (looked = false));
  }
}

/** The note of the day, only to read: a click anywhere on it opens it in Dailies. */
async function renderNote(): Promise<void> {
  const box = $("today-note");
  if (!box.firstElementChild) {
    box.innerHTML = `<div class="today-title"><h3>Today’s note</h3><button class="link" data-act="daily">Open in Dailies</button></div><div class="note-preview markdown" data-act="daily"></div>`;
  }
  const day = localDay();
  const path = await dailyPath(day);
  const { text } = await loadNote({ citekey: path, title: "", note_path: path, note_start: "" } as Article);
  if (!app.openToday || day !== localDay()) return;
  box.dataset.notePath = path;
  const body = text.replace(/^---\n[\s\S]*?\n---\n/, "").trim();
  // Inert: its links and boxes don't act here.
  const html = `<div inert>${body ? renderMarkdown(body, path) : `<p class="muted">Nothing written yet. Click to write.</p>`}</div>`;
  if (html === shownNote) return;
  shownNote = html;
  box.querySelector(".note-preview")!.innerHTML = html;
}

function renderReading(): void {
  const c = lib().current();
  current = c;
  if (!c) {
    $("today-reading").innerHTML = `<h3>Continue reading</h3><p class="muted">Open a PDF, and the page you stop at will be here.</p>`;
    return;
  }
  const marks = lib().paperHighlights(c.citekey, c.title).filter(isMarkup).length;
  const seen = knownPicture(c.citekey);
  $("today-reading").innerHTML = `
    <img alt="" ${seen ? `src="${esc(seen)}"` : c.pdf_path ? "" : "hidden"} />
    <div class="reading">
      <p class="kicker">Continue reading</p>
      <h3>${esc(c.title)}</h3>
      <p class="muted">${meta(c)}</p>
      <progress max="${c.pages}" value="${c.page}" aria-label="Page ${c.page} of ${c.pages}"></progress>
      <p class="muted">Page ${c.page} of ${c.pages}${marks ? ` · ${marks} highlight${marks === 1 ? "" : "s"}` : ""}</p>
      <div class="row wrap">
        ${c.pdf_path ? `<button data-act="open-current">Continue</button>` : ""}
        <button class="ghost" data-act="note-current">Note</button>
        <button class="ghost" data-act="finish">Mark as read</button>
      </div>
    </div>`;
  const img = $("today-reading").querySelector("img")!;
  void findPicture(c, (src) => {
    if (img.src !== src) img.src = src;
  }).then((found) => (img.hidden = !found));
}

function renderNext(): void {
  queue = readNext().filter((a) => a.citekey !== current?.citekey || a.title !== current.title);
  const daily = online() ? dailyHtml() : "";
  const few = daily ? FEWER : FEW;
  const shown = all ? queue : queue.slice(0, few);
  const total = lib().count({ read: -1 }) - Number(current?.read === -1);
  const n = waiting();
  $("today-next").innerHTML = `
    <div class="today-title"><h3>Read next</h3>
      ${queue.length > 1 ? `<button class="link" data-act="order" aria-pressed="${ordering}">${ordering ? "Done" : "Change the order"}</button>` : ""}
    </div>
    ${
      queue.length
        ? `<ol class="queue">${shown.map(rowHtml).join("")}</ol>`
        : `<p class="muted">Nothing to read. Give papers the status “To Read” in the library, and they will be here.</p>`
    }
    ${queue.length > few ? `<button class="link" data-act="all">${all ? "Show fewer" : `See all ${total.toLocaleString()} to read`}</button>` : ""}
    ${all && total > queue.length ? `<p class="muted">Showing the first ${queue.length}.</p>` : ""}
    ${daily}
    ${n ? `<p class="today-inbox"><span>${n} PDF${n === 1 ? " is" : "s are"} waiting to be added</span><button class="link" data-act="inbox">Sort ${n === 1 ? "it" : "them"}</button></p>` : ""}`;
}

function rowHtml(a: Article, i: number): string {
  const move = (act: string, label: string, sign: string, off: boolean) =>
    `<button class="small ghost" data-act="${act}" aria-label="${label}" title="${label}" ${off ? "disabled" : ""}>${sign}</button>`;
  return `<li data-n="${i}">
    <span class="rank">${i + 1}</span>
    <button class="paper" data-act="note"><span class="title">${esc(a.title)}</span><span class="meta">${meta(a)}</span></button>
    ${
      ordering
        ? move("first", "Move to the top", "⤒", i === 0) + move("up", "Move up", "↑", i === 0) + move("down", "Move down", "↓", i === queue.length - 1)
        : a.pdf_path
          ? `<button class="small ghost" data-act="open">Open PDF</button>`
          : ""
    }
  </li>`;
}

function renderComing(): void {
  const day = (d: string) => new Date(utc(d)).toLocaleDateString(undefined, { month: "short", timeZone: "UTC" });
  const today = localDay();
  const reviews = online() ? lib().reviews().filter((r) => r.status !== "submitted") : [];
  const list = [
    ...reviews.map((r) => ({ day: r.due, what: `Review ${r.number ? `paper ${r.number}` : r.title}`, more: `${shortVenue(r.venue)} ${r.year}${r.due && r.due < today ? " · late" : r.status === "started" ? " · in progress" : ""}`, act: "reviews" })),
    ...deadlines.filter((e) => e.over >= Date.now()).map((e) => ({ day: e.day, what: `${e.edition.venue} ${e.edition.year}`, more: e.kind === "abstract" ? "Abstract deadline" : "Paper deadline", act: "day" })),
  ]
    // A review without a deadline comes last.
    .sort((a, b) => (a.day || "9").localeCompare(b.day || "9"));
  const shown = [...list.filter((x) => x.act === "reviews").slice(0, DATES - 1), ...list.filter((x) => x.act === "day")].slice(0, DATES).sort((a, b) => (a.day || "9").localeCompare(b.day || "9"));
  $("today-coming").innerHTML = `
    <div class="today-title"><h3>Coming up</h3><button class="link" data-act="calendar">Calendar</button></div>
    ${
      shown.length
        ? `<ul class="coming">${shown
            .map(
              (x) => `<li><button data-act="${x.act}" data-day="${esc(x.day)}">
                <span class="when">${x.day ? `<b>${Number(x.day.slice(8))}</b> ${esc(day(x.day))}` : "–"}</span>
                <span class="what"><b>${esc(x.what)}</b><span class="muted">${esc(x.more)}</span></span></button></li>`,
            )
            .join("")}</ul>`
        : `<p class="muted">No review or deadline is known yet.</p>`
    }`;
}

async function onClick(e: Event): Promise<void> {
  const b = (e.target as HTMLElement).closest<HTMLElement>("[data-act]");
  if (!b) return;
  const act = b.dataset.act!;
  if (act === "daily") return openDaily(localDay());
  const i = Number(b.closest<HTMLElement>("[data-n]")?.dataset.n ?? -1);
  const a = queue[i] ?? current;
  const open = async (p: Article) => (await import("../reader")).openPaper(p);
  const note = async (p: Article) => {
    if (online()) await (await import("../notepopup")).openNotePopup(p);
  };
  if (act === "open-current" && current) await open(current);
  if (act === "note-current" && current) await note(current);
  if (act === "open" && a) await open(a);
  if (act === "note" && a) await note(a);
  if (act === "finish" && current) {
    await commit({ kind: "status", citekey: current.citekey, title: current.title, read: READ });
    app.refresh();
  }
  if (act === "order") ordering = !ordering;
  if (act === "all") all = !all;
  if (["order", "all"].includes(act)) renderNext();
  if (["first", "up", "down"].includes(act) && a) {
    await moveTo(readNext(), a, act === "first" ? 0 : readNext().findIndex((x) => x.citekey === queue[act === "up" ? i - 1 : i + 1].citekey && x.title === queue[act === "up" ? i - 1 : i + 1].title));
    renderNext();
    const now = act === "first" ? 0 : act === "up" ? i - 1 : i + 1;
    const row = $("today-next").querySelector(`[data-n="${now}"]`);
    // Keep the focus on the paper that moved.
    (row?.querySelector<HTMLElement>(`[data-act="${act}"]:not(:disabled)`) ?? row?.querySelector<HTMLElement>("button:not(:disabled)"))?.focus();
  }
  if (act === "inbox") go("inbox");
  if (act === "calendar") go("calendar");
  if (act === "reviews") go("reviews");
  if (act === "day") openDay(b.dataset.day!);
}
