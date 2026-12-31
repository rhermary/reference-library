// The small file that holds everything changed in the app.
//
// The reference database is 30+ MB and only changes after a crawl, so the app
// never writes it. Statuses, tags, projects, highlights, PDF records, papers to review
// and added papers are saved as a list of changes in a JSON file next to it, and re-applied on top
// of the database each time it is opened.

import type { Change } from "./db";

const VERSION = 1;

/** "database.sqlite" (or "database.sqlite.gz") -> "database.changes.json" */
export function changesPath(dbPath: string): string {
  return dbPath.replace(/\.gz$/i, "").replace(/\.(sqlite3?|db)$/i, "") + ".changes.json";
}

export function encodeChanges(changes: Change[]): Uint8Array {
  // One change per line, so the file stays readable and OneDrive's version history useful.
  const lines = changes.map((c) => JSON.stringify(c)).join(",\n");
  return new TextEncoder().encode(`{"version":${VERSION},"changes":[\n${lines}\n]}\n`);
}

/** Throws rather than return an empty list: a file we can't read must never be overwritten. */
export function decodeChanges(bytes: Uint8Array, name: string): Change[] {
  let file: { version?: number; changes?: Change[] };
  const text = new TextDecoder().decode(bytes);
  try {
    file = JSON.parse(text);
  } catch (err) {
    const start = text.slice(0, 40).replace(/\s+/g, " ");
    throw new Error(`${name} could not be read: received ${bytes.length} bytes starting "${start}" (${(err as Error).message})`);
  }
  if (!Array.isArray(file?.changes)) throw new Error(`${name} is not a list of changes from this app.`);
  if (file.version !== VERSION) throw new Error(`${name} was saved by a newer version of the app. Reload the page to update.`);
  return file.changes;
}

/** Changes with the same key set the same thing, so only the last one matters. */
function replaceKey(c: Change): string | null {
  switch (c.kind) {
    case "status":
    case "tags":
    case "details":
    case "pdfsource":
    case "position":
      return JSON.stringify([c.kind, c.citekey, c.title]);
    case "assign":
      return JSON.stringify([c.kind, c.citekey, c.title, c.project]);
    case "highlight":
      return JSON.stringify([c.kind, c.highlight.id]);
    case "highlight-delete":
      return JSON.stringify([c.kind, c.id]);
    case "review":
      return JSON.stringify([c.kind, c.review.id]);
    case "review-delete":
      return JSON.stringify([c.kind, c.id]);
    case "read-next":
      return c.kind;
    case "highlight-edit":
      // An edit may set only the colour or only the comment.
      return JSON.stringify([c.kind, c.id, c.color !== undefined, c.comment !== undefined]);
    default:
      return null;
  }
}

/** Changes that do nothing when repeated, so only the first one matters. */
function firstKey(c: Change): string | null {
  switch (c.kind) {
    case "add":
      return JSON.stringify([c.kind, c.article.citekey, c.article.title]);
    case "project":
      return JSON.stringify([c.kind, c.name]);
    default:
      return null;
  }
}

/**
 * Drop changes that a later one replaces, keeping the order of the rest.
 * Applying the result gives the same library as applying the full list.
 * Kinds without a rule above are all kept, which is always safe.
 */
export function compact(changes: Change[]): Change[] {
  const last = new Map<string, number>();
  const deleted = new Map<string, number>();
  changes.forEach((c, i) => {
    if (c.kind === "highlight-delete" || c.kind === "review-delete") deleted.set(c.id, i);
    const key = replaceKey(c);
    if (key) last.set(key, i);
  });
  const seen = new Set<string>();
  return changes.filter((c, i) => {
    // The deletion itself is kept: the database may hold the highlight or review too.
    if (c.kind === "review" && i < (deleted.get(c.review.id) ?? -1)) return false;
    if (c.kind === "highlight" && i < (deleted.get(c.highlight.id) ?? -1)) return false;
    if (c.kind === "highlight-edit" && i < (deleted.get(c.id) ?? -1)) return false;
    const key = replaceKey(c);
    if (key) return last.get(key) === i;
    const first = firstKey(c);
    if (!first) return true;
    if (seen.has(first)) return false;
    seen.add(first);
    return true;
  });
}
