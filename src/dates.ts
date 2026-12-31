// Deadlines and dates of conferences, for the calendar.
//
// They come from ccf-deadlines, a public list kept by volunteers (https://github.com/ccfddl/ccf-deadlines).
// Nothing about the library is sent: the whole list is downloaded and matched to the venues here.
// Dates added or corrected in the app are in the library's venue_dates table, and win.

import { get, set } from "./cache";
import type { OwnDates } from "./db";
import { shortVenue } from "./venues";

const SOURCE = "https://ccfddl.com/conference/allconf.yml";
const CACHE_KEY = "venue-dates";
/** How long a downloaded list is used before looking for a newer one. */
const FRESH = 12 * 3600_000;
const AOE = -12 * 60;

/** A deadline as announced: the day and time there, and how many minutes that clock is ahead of UTC. */
export interface Deadline {
  day: string;
  time: string;
  offset: number;
}

export interface Edition {
  /** Short name in the library when it is known there, otherwise the list's own. */
  venue: string;
  name: string;
  year: number;
  link: string;
  place: string;
  /** Days of the conference, "" when not known. */
  start: string;
  end: string;
  rounds: { abstract?: Deadline; paper?: Deadline; note: string }[];
  /** Entered in the app. */
  own?: boolean;
}

export interface Dates {
  fetched: number;
  editions: Edition[];
}

export interface CalendarEvent {
  kind: "abstract" | "paper" | "conference";
  edition: Edition;
  /** First and last day, YYYY-MM-DD. */
  day: string;
  end: string;
  deadline?: Deadline;
  note: string;
  /** When it is over, in ms. */
  over: number;
}

// ---------- Reading the list ----------

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const pad = (n: number) => String(n).padStart(2, "0");

/**
 * "June 3-7, 2027", "Nov 30 - December 5, 2026", "28 December 2026 - 2 January 2027"… -> first and last day.
 * With several places or parts ("May 31 and June 2-4, 2026"), from the first to the last of them.
 */
export function parseDays(text: string, year: number): { start: string; end: string } | null {
  const days: { month?: number; day?: number; year?: number }[] = [{}];
  for (const [token] of text.toLowerCase().matchAll(/[a-z]+|\d+|[-–—~]/g)) {
    const part = days[days.length - 1];
    if (/^\d/.test(token)) {
      const n = Number(token);
      if (n > 1000) part.year = n;
      else if (n < 1 || n > 31) continue;
      else if (part.day) days.push({ day: n });
      else part.day = n;
    } else if (/^([-–—~]|to|and)$/.test(token)) {
      if (part.day) days.push({});
    } else {
      const month = MONTHS.findIndex((m) => token.startsWith(m)) + 1;
      if (month && part.day && part.month) days.push({ month });
      else if (month) part.month = month;
    }
  }
  const parts = days.filter((p) => p.day);
  // "June 3-7": the month is said once, before the first day or after the last one.
  parts.forEach((p, i) => (p.month ??= parts[i - 1]?.month ?? parts.find((q) => q.month)?.month));
  if (!parts[0]?.month) return null;
  const last = parts[parts.length - 1];
  last.year ??= parts.find((p) => p.year)?.year ?? year;
  const all = parts.map((p) => `${p.year ?? last.year! - (p.month! > last.month! ? 1 : 0)}-${pad(p.month!)}-${pad(p.day!)}`).sort();
  const start = all[0];
  const end = all[all.length - 1];
  return all.every(isDay) && utc(end) - utc(start) <= 31 * DAY ? { start, end } : null;
}

const DAY = 24 * 3600_000;
/** Midnight UTC of a day, to count with. */
export const utc = (day: string): number => Date.parse(`${day}T00:00:00Z`);
export const addDays = (day: string, n: number): string => new Date(utc(day) + n * DAY).toISOString().slice(0, 10);
export const localDay = (d = new Date()): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const isDay = (s: string) => /^\d{4}-\d\d-\d\d$/.test(s) && !Number.isNaN(utc(s)) && addDays(s, 0) === s;

/** Minutes ahead of UTC. "PT" is Los Angeles time, which depends on the day; anything unknown counts as anywhere on Earth. */
function parseOffset(zone: string, day: string): number {
  if (/^P[DS]?T$/i.test(zone.trim())) {
    const hour = new Date(`${day}T20:00:00Z`).toLocaleString("en-US", { timeZone: "America/Los_Angeles", hour: "numeric", hourCycle: "h23" });
    return (Number(hour) - 20) * 60;
  }
  const m = zone.trim().match(/^(?:UTC|GMT)\s*(?:([+-])\s*(\d{1,2})(?::?(\d\d))?)?$/i);
  if (!m) return AOE;
  return m[1] ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0)) : 0;
}

function parseDeadline(value: unknown, zone: string): Deadline | undefined {
  const m = String(value ?? "").match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ]+(\d{1,2}):(\d\d))?/);
  if (!m) return undefined; // "TBD"
  const day = `${m[1]}-${pad(Number(m[2]))}-${pad(Number(m[3]))}`;
  return isDay(day) ? { day, time: m[4] ? `${pad(Number(m[4]))}:${m[5]}` : "23:59", offset: parseOffset(zone, day) } : undefined;
}

/** The moment of a deadline, in ms. */
export const moment = (d: Deadline): number => {
  const [h, m] = d.time.split(":").map(Number);
  return utc(d.day) + (h * 60 + m - d.offset) * 60_000;
};

interface RawConference {
  title?: string;
  description?: string;
  confs?: { year?: number; link?: string; timeline?: Record<string, unknown>[]; timezone?: string; date?: unknown; place?: string }[];
}

export function parseList(raw: RawConference[]): Edition[] {
  const from = new Date().getFullYear() - 1;
  return raw.flatMap((c) =>
    (c.confs ?? [])
      .filter((e) => Number(e.year) >= from)
      .map((e) => {
        const zone = String(e.timezone ?? "");
        return {
          venue: String(c.title ?? "").trim(),
          name: String(c.description ?? "").trim(),
          year: Number(e.year),
          link: /^https?:\/\//i.test(e.link ?? "") ? e.link! : "",
          place: String(e.place ?? "").trim(),
          ...(parseDays(String(e.date ?? ""), Number(e.year)) ?? { start: "", end: "" }),
          rounds: (e.timeline ?? []).map((t) => ({
            abstract: parseDeadline(t.abstract_deadline, zone),
            paper: parseDeadline(t.deadline, zone),
            note: String(t.comment ?? "").trim(),
          })),
        };
      }),
  );
}

/** The list kept on this device, and a newer one when it is old or `force` is set. */
export const cachedDates = (): Promise<Dates | undefined> => get<Dates>(CACHE_KEY);
export const isFresh = (d: Dates | undefined): boolean => !!d && Date.now() - d.fetched < FRESH;

export async function downloadDates(): Promise<Dates> {
  const res = await fetch(SOURCE, { cache: "no-cache" });
  if (!res.ok) throw new Error(`the list of dates answered ${res.status}`);
  const { parse } = await import("yaml");
  const raw = parse(await res.text());
  if (!Array.isArray(raw)) throw new Error("the list of dates has an unknown format");
  const dates = { fetched: Date.now(), editions: parseList(raw) };
  await set(CACHE_KEY, dates);
  return dates;
}

// ---------- Matching with the library ----------

/** Names in the list that differ from the ones used here. */
const OTHER_NAMES: Record<string, string> = { "ACM MM": "ACMMM", SIGKDD: "KDD" };

/**
 * The library's short name for a conference of the list, or the list's own.
 * `known` has the library's short and long names in lower case. The rules for venue names aren't used
 * on the long name: they are made for the library's venues, and would take PAKDD for KDD.
 */
export function venueOf(e: Edition, known: Map<string, string>): string {
  const own = shortVenue(OTHER_NAMES[e.venue] ?? e.venue);
  return known.get(own.toLowerCase()) ?? known.get(e.name.toLowerCase()) ?? own;
}

/** Every edition under the library's names, with the dates entered in the app in place of the list's. */
export function mergeDates(list: Edition[], own: OwnDates[], known: Map<string, string>): Edition[] {
  const key = (venue: string, year: number) => JSON.stringify([venue.toLowerCase(), year]);
  const mine = new Map(own.map((o) => [key(o.venue, o.year), o]));
  const deadline = (day: string): Deadline | undefined => (day ? { day, time: "23:59", offset: AOE } : undefined);
  const merged = list.map((e) => ({ ...e, venue: venueOf(e, known) })).filter((e) => !mine.has(key(e.venue, e.year)));
  for (const o of own) {
    merged.push({
      venue: o.venue,
      name: "",
      year: o.year,
      link: o.link,
      place: o.place,
      start: o.start,
      end: o.end || o.start,
      rounds: o.abstract || o.paper ? [{ abstract: deadline(o.abstract), paper: deadline(o.paper), note: "" }] : [],
      own: true,
    });
  }
  return merged;
}

/** Everything to put on the calendar, in order. */
export function eventsOf(editions: Edition[]): CalendarEvent[] {
  const events: CalendarEvent[] = [];
  for (const edition of editions) {
    for (const r of edition.rounds) {
      for (const kind of ["abstract", "paper"] as const) {
        const deadline = r[kind];
        if (deadline) events.push({ kind, edition, day: deadline.day, end: deadline.day, deadline, note: r.note, over: moment(deadline) });
      }
    }
    if (edition.start) {
      const { start: day, end } = edition;
      events.push({ kind: "conference", edition, day, end, note: "", over: new Date(`${end}T23:59:59`).getTime() });
    }
  }
  const order = { abstract: 0, paper: 1, conference: 2 };
  return events.sort((a, b) => a.day.localeCompare(b.day) || order[a.kind] - order[b.kind] || a.edition.venue.localeCompare(b.edition.venue));
}
