// Papers someone found for the user (a list made by Claude, for now) that aren't in the library.
// They are kept in suggestions.json, next to the database and apart from it: they only become
// papers of the library when the user adds them.
//
// Each device keeps a copy. Two copies are merged paper by paper, the last change of each winning,
// so nothing is lost when two devices change the list, or when one was offline.

import { get, set } from "./cache";
import { normTitle } from "./db";
import * as drive from "./drive";

const VERSION = 1;
const MAX_ATTEMPTS = 4;
/** Quick successive changes are saved together. */
const SAVE_DELAY = 1_500;

/** new: not decided; later: kept; dismissed and added: remembered, so that they aren't suggested again. */
export type State = "new" | "later" | "dismissed" | "added";
const STATES: State[] = ["new", "later", "dismissed", "added"];

/** What a list of suggestions says about a paper. */
export interface Found {
  title: string;
  authors: string[];
  venue: string;
  year: number;
  link: string;
  pdfLink: string;
  abstract: string;
  /** Why it was suggested. */
  why: string;
}

export interface Suggestion extends Found {
  /** What was asked for. */
  topic: string;
  /** The day (YYYY-MM-DD) of the daily list it is from, "" when it answers a question. */
  daily: string;
  state: State;
  /** When it was suggested, and when its state last changed: ISO dates. */
  date: string;
  changed: string;
}

interface Cached {
  eTag: string | undefined;
  /** Something here is not in the file yet. */
  dirty: boolean;
  papers: Suggestion[];
}

const text = (v: unknown, max = 500) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
/** The links come from a file: only ever open web pages. */
const webLink = (v: unknown) => (/^https?:\/\//i.test(text(v, 2000)) ? text(v, 2000) : "");

function readFound(p: Record<string, unknown>): Found {
  const authors = Array.isArray(p.authors) ? p.authors : typeof p.authors === "string" ? p.authors.split(/\s*[,;]\s*/) : [];
  return {
    title: text(p.title),
    authors: authors.map((a) => text(a, 200)).filter(Boolean),
    venue: text(p.venue, 200),
    year: Number(p.year) || 0,
    link: webLink(p.link),
    pdfLink: webLink(p.pdfLink),
    abstract: text(p.abstract, 6000),
    why: text(p.why, 1500),
  };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

const dayIn = (v: unknown) => (/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(text(v)) ? text(v) : "");

/** The papers of a file, "" as topic when it doesn't say. Throws when it isn't a list of suggestions. */
function parse(bytes: Uint8Array): Record<string, unknown>[] {
  const file: unknown = JSON.parse(new TextDecoder().decode(bytes));
  if (!isObject(file) || !Array.isArray(file.suggestions)) throw new Error("it is not a list of suggestions");
  if (file.version !== VERSION) throw new Error("it was made for a newer version of the app. Reload the page to update");
  return file.suggestions.filter(isObject).map((p) => ({ topic: file.topic, daily: file.daily, ...p }));
}

const keyOf = (p: { title: string }) => normTitle(p.title) || p.title;

/** By key. A Map keeps the order of the lists. */
let papers = new Map<string, Suggestion>();
let eTag: string | undefined;
let dirty = false;
let timer: number | undefined;
let running: Promise<void> | null = null;
let again = false;
/** Why the last save didn't work, "" when it did. */
export let problem = "";
export const hooks = { changed: () => {} };

export const all = (): Suggestion[] => [...papers.values()];
/** Those the user can still decide on. */
export const open = (): Suggestion[] => all().filter((p) => p.state === "new" || p.state === "later");

/** Next to the database. */
let path = "suggestions.json";
const cacheKey = () => `suggestions:${path}`;

const keep = () => set(cacheKey(), { eTag, dirty, papers: all() } satisfies Cached);

/** Show the copy on this device, then bring in what other devices did. */
export async function start(dbPath: string): Promise<void> {
  path = `${dbPath.slice(0, dbPath.lastIndexOf("/") + 1)}suggestions.json`;
  const kept = await get<Cached>(cacheKey());
  if (kept) {
    // Something may have been added while the copy was read.
    const made = all();
    papers = new Map(kept.papers.map((p) => [keyOf(p), p]));
    merge(made);
    eTag = kept.eTag;
    dirty ||= kept.dirty;
    hooks.changed();
  }
  await sync();
}

/** Take over the papers that are new here or changed later than here. Returns whether the others lack something of ours. */
function merge(theirs: Suggestion[]): boolean {
  const known = new Map(theirs.map((p) => [keyOf(p), p.changed]));
  for (const p of theirs) {
    const mine = papers.get(keyOf(p));
    if (!mine || mine.changed < p.changed) papers.set(keyOf(p), p);
  }
  return all().some((p) => (known.get(keyOf(p)) ?? "") < p.changed);
}

function decode(bytes: Uint8Array): Suggestion[] {
  return parse(bytes).map((p) => ({
    ...readFound(p),
    topic: text(p.topic),
    daily: dayIn(p.daily),
    state: STATES.includes(p.state as State) ? (p.state as State) : "new",
    date: text(p.date),
    changed: text(p.changed),
  }));
}

// One paper per line, so that OneDrive's version history stays readable.
const encode = () => new TextEncoder().encode(`{"version":${VERSION},"suggestions":[\n${all().map((p) => JSON.stringify(p)).join(",\n")}\n]}\n`);

/** Read the file if it changed, and save it if something here is newer. Only one runs at a time. */
export function sync(): Promise<void> {
  window.clearTimeout(timer);
  if (running) {
    again = true;
    return running;
  }
  running = exchange()
    .then(() => (problem = ""))
    .catch((err: Error) => (problem = err.message))
    .then(() => {
      running = null;
      hooks.changed();
      if (!again) return;
      again = false;
      return sync();
    });
  return running;
}

async function exchange(): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    const item = await drive.getItemOrNull(path);
    if (item && item.eTag !== eTag) {
      let theirs: Suggestion[] = [];
      // A file that can't be read is never overwritten: this throws.
      await drive.downloadById(item.id, (bytes) => void (theirs = decode(bytes)));
      dirty = merge(theirs);
    } else if (!item) dirty = papers.size > 0;
    eTag = item?.eTag;
    if (!dirty) break;
    const sent = encode();
    dirty = false;
    try {
      eTag = (await drive.upload(path, sent, eTag ?? "new")).eTag;
      break;
    } catch (err) {
      dirty = true;
      await keep();
      // Another device saved in between: take its changes, then try again.
      if (!(err instanceof drive.ConflictError) || attempt === MAX_ATTEMPTS) throw err;
    }
  }
  await keep();
}

async function changed(): Promise<void> {
  dirty = true;
  await keep();
  hooks.changed();
  window.clearTimeout(timer);
  timer = window.setTimeout(() => void sync(), SAVE_DELAY);
}

export const setState = (p: Suggestion, state: State): Promise<void> => put([{ ...p, state }]);

/** The paper as it is here, whatever was decided about it. */
export const find = (p: { title: string }) => papers.get(keyOf(p));

/** Put papers on the list, or back on it. */
export async function put(list: Suggestion[]): Promise<void> {
  const now = new Date().toISOString();
  for (const p of list) papers.set(keyOf(p), { ...p, changed: now });
  if (list.length) await changed();
}

/** Read a list of suggestions from a file. The papers are not put on the list here yet: see put(). */
export async function read(name: string, bytes: Uint8Array): Promise<Suggestion[]> {
  let list: Record<string, unknown>[];
  try {
    list = parse(bytes);
  } catch (err) {
    throw new Error(`${name} can't be used: ${err instanceof SyntaxError ? "it is not a list of suggestions" : (err as Error).message}.`);
  }
  const now = new Date().toISOString();
  const found = new Map<string, Suggestion>();
  for (const p of list) {
    const daily = dayIn(p.daily);
    const topic = text(p.topic) || (daily ? "" : name.replace(/\.json$/i, ""));
    const paper: Suggestion = { ...readFound(p), topic, daily, state: "new", date: now, changed: now };
    if (paper.title && !found.has(keyOf(paper))) found.set(keyOf(paper), paper);
  }
  if (!found.size) throw new Error(`${name} has no papers in it.`);
  // What was decided on another device counts too. Without a connection, that is sorted out later.
  await sync();
  return [...found.values()];
}
