// The calendar of venues: submission deadlines and conferences, by month, with what comes next below.

import { $, app, closePanel, commit, esc, lib, openPanel } from "../app";
import { addDays, cachedDates, downloadDates, eventsOf, isFresh, localDay, mergeDates, moment, utc, type CalendarEvent, type Dates, type Edition } from "../dates";
import type { OwnDates } from "../db";
import { shortVenue } from "../venues";
import { filters } from "./sidebar";

const ALL_KEY = "reference-library:calendar-all";
/** Events drawn on top of each other in a week; the rest are counted. */
const LANES = 4;
const SHORT = 10;
const LABEL = { abstract: "Abstract deadline", paper: "Paper deadline", conference: "Conference" };

let dates: Dates | undefined;
let loading = false;
let problem = "";
/** First day of the month shown. */
let month = `${localDay().slice(0, 7)}-01`;
let day: string | null = null;
let query = "";
const expanded = new Set<string>();
let editions: Edition[] = [];
let listed: CalendarEvent[] = [];
/** Papers per venue of the library. */
let papers = new Map<string, number>();

const showAll = () => localStorage.getItem(ALL_KEY) === "1";

export function initCalendar(): void {
  app.showCalendar = showCalendar;
  $("calendar").innerHTML = `
    <div class="cal-top">
      <h2>Calendar</h2>
      <button class="small" data-act="add">+ Add dates</button>
    </div>
    <div class="cal-filters">
      <input id="cal-q" type="search" placeholder="Find a venue…" aria-label="Find a venue" />
      <label class="check"><input id="cal-all" type="checkbox" ${showAll() ? "checked" : ""} /> Also venues I have no papers from</label>
    </div>
    <div id="cal-body"></div>`;
  $("calendar").addEventListener("click", onClick);
  $("cal-q").oninput = () => {
    query = $<HTMLInputElement>("cal-q").value.trim().toLowerCase();
    render();
  };
  $("cal-all").onchange = () => {
    localStorage.setItem(ALL_KEY, $<HTMLInputElement>("cal-all").checked ? "1" : "0");
    render();
  };
}

function showCalendar(on: boolean): void {
  if (on === app.calendarOpen) return;
  app.calendarOpen = on;
  $("library").classList.toggle("on-calendar", on);
  app.navChanged();
  if (!on) return;
  render();
  window.scrollTo({ top: 0 });
  void load();
}

async function load(force = false): Promise<void> {
  if (loading) return;
  loading = true;
  problem = "";
  try {
    dates ??= await cachedDates();
    render();
    if (force || !isFresh(dates)) dates = await downloadDates();
  } catch (err) {
    problem = navigator.onLine ? `The dates couldn't be downloaded: ${(err as Error).message}.` : "You are offline, so new dates can't be downloaded.";
  }
  loading = false;
  render();
}

/** Draw the calendar again, if it is open (also after a change in the library). */
export function renderCalendar(): void {
  if (app.calendarOpen) render();
}

/** Look up the venues of the library, and the dates known for them. */
function readLibrary(): Map<string, string> {
  papers = new Map();
  const known = new Map<string, string>();
  const names = new Map<string, string>();
  const venues = lib().venueList();
  for (const v of venues) if (v.name) known.set(v.name.toLowerCase(), v.short);
  for (const v of venues) {
    known.set(v.short.toLowerCase(), v.short);
    papers.set(v.short, v.count);
    names.set(v.short, v.name);
  }
  editions = mergeDates(dates?.editions ?? [], lib().venueDates(), known);
  return names;
}

/** How many of the venues with the most papers count for the Today page. */
const MAIN_VENUES = 20;

/** The next deadlines of the main venues of the library, and of those whose dates were entered by hand. */
export async function nextDeadlines(limit: number): Promise<CalendarEvent[]> {
  dates ??= await cachedDates();
  if (!isFresh(dates) && navigator.onLine) dates = await downloadDates().catch(() => dates);
  readLibrary();
  const main = new Set([...papers].filter(([, n]) => n).sort((a, b) => b[1] - a[1]).slice(0, MAIN_VENUES).map(([venue]) => venue));
  const now = Date.now();
  return eventsOf(editions.filter((e) => e.own || main.has(e.venue)))
    .filter((e) => e.kind !== "conference" && e.over >= now)
    .sort((a, b) => a.over - b.over)
    .slice(0, limit);
}

/** Open the calendar on a day. */
export function openDay(d: string): void {
  day = d;
  month = `${d.slice(0, 7)}-01`;
  app.showTopic(null);
  app.showCalendar(true);
}

function render(): void {
  const names = readLibrary();
  const all = $<HTMLInputElement>("cal-all").checked;
  const wanted = (venue: string, name: string, mine = false) =>
    (all || mine || !!papers.get(venue)) && (!query || `${venue} ${name} ${names.get(venue) ?? ""}`.toLowerCase().includes(query));
  const events = eventsOf(editions.filter((e) => wanted(e.venue, e.name, e.own)));

  const now = Date.now();
  const coming = events.filter((e) => e.over >= now);
  const withDates = new Set(coming.map((e) => e.edition.venue));
  const without = [...papers].filter(([venue, count]) => count && !withDates.has(venue) && wanted(venue, "")).map(([venue]) => venue);
  listed = [];
  $("cal-body").innerHTML = `
    ${monthHtml(events)}
    ${problem ? `<p class="warn" role="status">${esc(problem)}</p>` : ""}
    ${
      day
        ? `<div class="cal-top"><h3>${esc(longDay(day))}</h3><button class="small ghost" data-act="all-days">Show all</button></div>
           ${list("day", events.filter((e) => e.day <= day! && e.end >= day!), "Nothing on this day.")}`
        : `<h3>Next deadlines</h3>
           ${list("deadlines", coming.filter((e) => e.kind !== "conference").sort((a, b) => a.over - b.over), loading && !dates ? "Loading the dates…" : "No deadline is known yet.")}
           <h3>Next conferences</h3>
           ${list("conferences", coming.filter((e) => e.kind === "conference"), loading && !dates ? "Loading the dates…" : "No conference is known yet.")}`
    }
    ${
      without.length && dates
        ? `<details ${expanded.has("without") ? "open" : ""}><summary data-act="without">No coming dates for ${without.length.toLocaleString()} venue${without.length === 1 ? "" : "s"}</summary>
           <p class="muted">Journals have none, and some conferences haven't announced theirs or aren't in the list. Press one to add its dates.</p>
           <div class="chips">${without.slice(0, 150).map((v) => `<button class="chip" data-act="add" data-venue="${esc(v)}">${esc(v)}</button>`).join("")}</div>
           ${without.length > 150 ? `<p class="muted">…and ${without.length - 150} more with fewer papers.</p>` : ""}</details>`
        : ""
    }
    <p class="muted small">Dates from <a href="https://github.com/ccfddl/ccf-deadlines" target="_blank" rel="noopener">ccf-deadlines</a>, a list kept by volunteers. Check the conference's site before you rely on one.
      ${dates ? `Downloaded ${esc(new Date(dates.fetched).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }))}.` : ""}
      <button class="link" data-act="reload" ${loading ? "disabled" : ""}>${loading ? "Updating…" : "Update now"}</button></p>`;
}

// ---------- The month ----------

const dateText = (d: string, o: Intl.DateTimeFormatOptions) => new Date(utc(d)).toLocaleDateString(undefined, { ...o, timeZone: "UTC" });
const longDay = (d: string) => dateText(d, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
const shortDay = (d: string) => dateText(d, { weekday: "short", day: "numeric", month: "short", year: "numeric" });

function monthHtml(events: CalendarEvent[]): string {
  const today = localDay();
  const first = new Date(utc(month));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
  let weekStart = addDays(month, -((first.getUTCDay() + 6) % 7)); // Monday
  const weeks: string[] = [];
  const heads = Array.from({ length: 7 }, (_, i) => `<span>${esc(dateText(addDays(weekStart, i), { weekday: "short" }))}</span>`).join("");
  for (; weekStart <= last; weekStart = addDays(weekStart, 7)) weeks.push(weekHtml(events, weekStart, today));
  return `
    <div class="cal-nav">
      <button class="small ghost" data-act="prev" aria-label="Previous month">‹</button>
      <h3 aria-live="polite">${esc(dateText(month, { month: "long", year: "numeric" }))}</h3>
      <button class="small ghost" data-act="next" aria-label="Next month">›</button>
      <button class="small ghost" data-act="today">Today</button>
      <span class="cal-legend"><i class="abstract"></i>Abstract <i class="paper"></i>Paper <i class="conference"></i>Conference</span>
    </div>
    <div class="cal-month"><div class="cal-heads" aria-hidden="true">${heads}</div>${weeks.join("")}</div>`;
}

function weekHtml(events: CalendarEvent[], from: string, today: string): string {
  const to = addDays(from, 6);
  const col = (d: string) => (utc(d) - utc(from)) / 86_400_000 + 1;
  const inWeek = events.filter((e) => e.day <= to && e.end >= from);
  const lanes: number[] = []; // last column taken in each lane
  const more = Array<number>(8).fill(0);
  const bars: string[] = [];
  // Deadlines first, so a busy week never hides one behind a conference.
  for (const e of [...inWeek].sort((a, b) => Number(a.kind === "conference") - Number(b.kind === "conference"))) {
    const a = col(e.day < from ? from : e.day);
    const b = col(e.end > to ? to : e.end);
    let lane = lanes.findIndex((end) => end < a);
    if (lane < 0) lane = lanes.length;
    if (lane >= LANES) {
      for (let i = a; i <= b; i++) more[i]++;
      continue;
    }
    lanes[lane] = b;
    bars.push(`<span class="bar-event ${e.kind}" style="grid-column:${a}/${b + 1};grid-row:${lane + 2}">${esc(e.edition.venue)}</span>`);
  }
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = addDays(from, i);
    const here = inWeek.filter((e) => e.day <= d && e.end >= d);
    const what = here.length ? `: ${here.map((e) => `${e.edition.venue} ${LABEL[e.kind].toLowerCase()}`).join(", ")}` : "";
    const cls = [d.slice(0, 7) !== month.slice(0, 7) && "other", d === today && "today", d === day && "on"].filter(Boolean).join(" ");
    return `<button class="cal-day ${cls}" style="grid-column:${i + 1}" data-act="day" data-day="${d}" aria-pressed="${d === day}" aria-label="${esc(longDay(d) + what)}"><span>${Number(d.slice(8))}</span></button>`;
  });
  const extra = more.map((n, i) => (n ? `<span class="cal-more" style="grid-column:${i};grid-row:-2">+${n}</span>` : ""));
  return `<div class="cal-week" style="--lanes:${Math.max(lanes.length, 2)}">${days.join("")}${bars.join("")}${extra.join("")}</div>`;
}

// ---------- The list ----------

function list(id: string, events: CalendarEvent[], empty: string): string {
  if (!events.length) return `<p class="muted">${empty}</p>`;
  const shown = expanded.has(id) || id === "day" ? events : events.slice(0, SHORT);
  return `<ul class="cal-list">${shown.map(itemHtml).join("")}</ul>
    ${events.length > SHORT && id !== "day" ? `<button class="link" data-act="more" data-list="${id}">${shown.length < events.length ? `Show all ${events.length}` : "Show fewer"}</button>` : ""}`;
}

function itemHtml(e: CalendarEvent): string {
  const { edition } = e;
  const n = listed.push(e) - 1;
  const count = papers.get(edition.venue) ?? 0;
  return `<li data-n="${n}" class="${e.kind}">
    <div class="cal-item-head"><b>${esc(edition.venue)} ${edition.year}</b> <span>${LABEL[e.kind]}</span><span class="left">${esc(left(e))}</span></div>
    <p>${esc(whenText(e))}</p>
    ${e.note || edition.place ? `<p class="muted">${esc([e.note, edition.place].filter(Boolean).join(" · "))}</p>` : ""}
    <div class="row wrap">
      ${edition.link ? `<a href="${esc(edition.link)}" target="_blank" rel="noopener">Website</a>` : ""}
      ${count ? `<button class="link" data-act="papers">${count.toLocaleString()} paper${count === 1 ? "" : "s"} in my library</button>` : ""}
      <button class="link" data-act="edit">${edition.own ? "Edit my dates" : "Correct the dates"}</button>
    </div>
  </li>`;
}

function whenText(e: CalendarEvent): string {
  if (!e.deadline) return e.day === e.end ? shortDay(e.day) : `${shortDay(e.day)} to ${shortDay(e.end)}`;
  const { day: d, time, offset } = e.deadline;
  const hours = Math.abs(offset) / 60;
  const zone = offset === -720 ? "anywhere on Earth" : `UTC${offset ? (offset < 0 ? "−" : "+") + hours : ""}`;
  const here = new Date(moment(e.deadline));
  return `${shortDay(d)}, ${time} ${zone} (${here.toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} your time)`;
}

function left(e: CalendarEvent): string {
  const now = Date.now();
  if (e.over < now) return "Over";
  if (e.deadline) {
    const hours = Math.floor((e.over - now) / 3600_000);
    return hours < 1 ? "Less than an hour left" : hours < 48 ? `${hours} hour${hours === 1 ? "" : "s"} left` : `${Math.floor(hours / 24)} days left`;
  }
  const days = Math.round((utc(e.day) - utc(localDay())) / 86_400_000);
  return days <= 0 ? "Now" : days === 1 ? "Tomorrow" : `In ${days} days`;
}

// ---------- Actions ----------

function moveMonth(n: number): void {
  const d = new Date(utc(month));
  month = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1)).toISOString().slice(0, 10);
  day = null;
}

function onClick(e: Event): void {
  const el = (e.target as HTMLElement).closest<HTMLElement>("[data-act]");
  if (!el) return;
  const act = el.dataset.act!;
  const event = listed[Number(el.closest<HTMLElement>("li[data-n]")?.dataset.n)];
  if (act === "add") return openForm({ venue: el.dataset.venue ?? "", year: new Date().getFullYear() + 1 });
  if (act === "edit") return editDates(event);
  if (act === "papers") return showPapers(event.edition.venue);
  if (act === "reload") return void load(true);
  if (act === "without") {
    // <details> opens by itself; only remember it for the next drawing.
    expanded.has("without") ? expanded.delete("without") : expanded.add("without");
    return;
  }
  if (act === "prev") moveMonth(-1);
  if (act === "next") moveMonth(1);
  if (act === "today") {
    month = `${localDay().slice(0, 7)}-01`;
    day = null;
  }
  if (act === "all-days") day = null;
  if (act === "more") expanded.has(el.dataset.list!) ? expanded.delete(el.dataset.list!) : expanded.add(el.dataset.list!);
  if (act === "day") {
    day = day === el.dataset.day ? null : el.dataset.day!;
    if (day) month = `${day.slice(0, 7)}-01`;
  }
  render();
  // The button pressed was drawn again: give it the focus back.
  const again = act === "day" ? `[data-day="${el.dataset.day}"]` : act === "more" ? `[data-list="${el.dataset.list}"]` : `[data-act="${act}"]`;
  $("cal-body").querySelector<HTMLElement>(again)?.focus({ preventScroll: true });
  // On a phone the list of the day can be below the screen.
  if (act === "day" && day) $("cal-body").querySelector(".cal-month + .warn + .cal-top, .cal-month + .cal-top")?.nextElementSibling?.scrollIntoView({ block: "nearest" });
}

function showPapers(venue: string): void {
  app.showTopic(null);
  Object.assign(filters, { read: null, project: null, venue, year: null, tag: null, pdf: null });
  $<HTMLInputElement>("q").value = "";
  app.refresh();
  window.scrollTo({ top: 0 });
}

function editDates(e: CalendarEvent): void {
  const { edition } = e;
  const round = edition.rounds.find((r) => r[e.kind as "paper"] === e.deadline && e.deadline) ?? edition.rounds[edition.rounds.length - 1];
  openForm({
    venue: edition.venue,
    year: edition.year,
    abstract: round?.abstract?.day,
    paper: round?.paper?.day,
    start: edition.start,
    end: edition.end,
    place: edition.place,
    link: edition.link,
  });
}

function openForm(d: Partial<OwnDates>): void {
  const own = lib().venueDates().find((o) => o.venue === d.venue && o.year === d.year);
  const field = (name: keyof OwnDates, label: string, type: string, extra = "") =>
    `<label>${label}<input name="${name}" type="${type}" value="${esc(d[name] ?? "")}" ${extra} /></label>`;
  $("venue-dates").innerHTML = `
    <h2>Dates of a venue</h2>
    <p class="muted">These replace the ones from the list for that year, all rounds included. Deadlines count until the end of the day anywhere on Earth.</p>
    <form>
      <div class="list-fields">
        ${field("venue", "Venue", "text", 'list="venue-list" required autocomplete="off"')}
        ${field("year", "Year", "number", 'min="1990" max="2100" required')}
        ${field("abstract", "Abstract deadline", "date")}
        ${field("paper", "Paper deadline", "date")}
        ${field("start", "Conference starts", "date")}
        ${field("end", "Conference ends", "date")}
        ${field("place", "Place", "text")}
        ${field("link", "Website", "url", 'placeholder="https://…"')}
      </div>
      <p class="muted" role="status"></p>
      <div class="row wrap"><button>Save</button>${own ? `<button type="button" class="ghost" data-remove>Remove my dates</button>` : ""}</div>
    </form>`;
  const form = $("venue-dates").querySelector("form")!;
  form.onsubmit = (ev) => {
    ev.preventDefault();
    void saveForm(form);
  };
  form.oninput = () => (form.querySelector("[role=status]")!.textContent = "");
  const remove = form.querySelector<HTMLElement>("[data-remove]");
  if (remove && own) remove.onclick = () => void store({ venue: own.venue, year: own.year, abstract: "", paper: "", start: "", end: "", place: "", link: "" });
  openPanel("venue-dates");
}

async function saveForm(form: HTMLFormElement): Promise<void> {
  const value = (n: string) => (form.elements.namedItem(n) as HTMLInputElement).value.trim();
  const say = (text: string) => (form.querySelector("[role=status]")!.textContent = text);
  const d: OwnDates = {
    venue: shortVenue(value("venue")),
    year: Number(value("year")),
    abstract: value("abstract"),
    paper: value("paper"),
    start: value("start") || value("end"),
    end: value("end") || value("start"),
    place: value("place"),
    link: value("link"),
  };
  if (!d.abstract && !d.paper && !d.start) return void say("Fill in at least one date.");
  if (d.start > d.end) return void say("The conference ends before it starts.");
  if (d.link && !/^https?:\/\//i.test(d.link)) return void say("The website must start with https://.");
  // Use the capitals the library has.
  d.venue = lib().venueList().find((v) => v.short.toLowerCase() === d.venue.toLowerCase())?.short ?? d.venue;
  await store(d);
}

async function store(d: OwnDates): Promise<void> {
  await commit({ kind: "venue-dates", ...d });
  closePanel("venue-dates");
  render();
}
