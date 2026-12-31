// The reference database (SQLite) running in the browser with sql.js (WebAssembly).
//
// The `articles`, `filenames` and `interest` tables are shared with the Python
// crawler, so their columns are left untouched. Everything the app adds lives
// in its own tables:
//   pdf_files        where each paper's PDF is in OneDrive
//   projects         research projects / topics
//   article_projects which papers belong to which projects (many-to-many)
//   venues           short and long names of venues
//   venue_aliases    former names of a venue, so that papers recorded under them follow
//   venue_dates      deadlines and conference dates entered in the app, for the calendar
//   reviews          papers to review for a conference; they are not part of the library
//   reading          the page each paper was left at, for "Continue reading"
//   read_next        the papers put first in the list of papers to read, in order
//   citekey_renames  citekeys changed by tools/unique_citekeys.py

import initSqlJs, { type Database, type SqlJsStatic, type SqlValue } from "sql.js";
import wasmUrl from "sql.js/dist/sql-wasm.wasm?url";
import { LONG_NAMES, setKnownVenues, shortVenue } from "./venues";

let SQL: SqlJsStatic | null = null;

async function sqlJs(): Promise<SqlJsStatic> {
  SQL ??= await initSqlJs({ locateFile: () => wasmUrl });
  return SQL;
}

export interface Article {
  citekey: string;
  title: string;
  authors: string | null;
  venue: string | null;
  year: number | null;
  read: number;
  link: string | null;
  pdf_link: string | null;
  tags: string | null;
  filename: string | null;
  pdf_path: string | null;
  /** official | arxiv | submission | unknown, or null when not checked. */
  pdf_source: string | null;
  pdf_source_detail: string | null;
  /** Project names, joined with "\u001f". */
  projects: string | null;
  /** Where its note is and what a new one starts with, when it isn't Papers/<citekey>.md. */
  note_path?: string;
  note_start?: string;
}

/** A submission the user was asked to review. Confidential: kept out of the library and never looked up online. */
export interface Review {
  id: string;
  title: string;
  venue: string;
  year: number;
  /** The conference's number for the paper. */
  number: string;
  /** YYYY-MM-DD, or "" when not known. */
  due: string;
  status: "todo" | "started" | "submitted";
  link: string;
  /** Its files without the extension: <base>.pdf and <base>.md. Doesn't change once chosen. */
  base: string;
  pdf: boolean;
  added: string;
}

/** Where reading a paper stopped. */
export interface Position {
  page: number;
  pages: number;
  /** When it was last read, as an ISO date and time. */
  opened: string;
}

/** The codes of the `interest` table the app gives a meaning to. */
export const TO_READ = -1;
export const NOT_READ = 0;
export const READ = 1;

export interface Status {
  read: number;
  meaning: string;
  count: number;
}

export interface Project {
  id: number;
  name: string;
  count: number;
}

/** A highlight made in the app. Rects are fractions (0–1) of the page size. */
export interface Highlight {
  id: string;
  citekey: string;
  title: string;
  page: number;
  rects: { x: number; y: number; w: number; h: number }[];
  text: string;
  color: string;
  comment: string;
  created: string;
  /** The PDF it was made on: the fingerprint pdf.js gives it. Not known for older highlights. */
  pdf?: string | null;
  /** What it is when it isn't a highlight (annotations.ts). */
  type?: "note" | "ink" | "underline" | "strikeout" | null;
  /** The strokes of handwriting, in JSON. */
  data?: string | null;
}

export interface NewArticle {
  citekey: string;
  title: string;
  authors: string[];
  venue: string;
  year: number;
  link: string;
  pdf_link: string;
  tags: string[];
  read: number;
}

/** Dates of a venue entered in the app. Days are YYYY-MM-DD, "" when not known. */
export interface OwnDates {
  venue: string;
  year: number;
  abstract: string;
  paper: string;
  start: string;
  end: string;
  place: string;
  link: string;
}

/**
 * A change made in the app. Changes are saved as a list in their own small file
 * and re-applied on top of the reference database every time it is opened, so
 * each one must be safe to apply twice. When adding a kind, also add it to
 * tools/merge_changes.py, and to compact() in changes.ts if a later change can
 * replace an earlier one.
 */
export type Change =
  | { kind: "status"; citekey: string; title: string; read: number }
  | { kind: "tags"; citekey: string; title: string; tags: string[] }
  | { kind: "add"; article: NewArticle; date: string }
  | { kind: "details"; citekey: string; title: string; venue: string; year: number }
  | { kind: "pdf"; citekey: string; title: string; path: string; date: string; source?: string; detail?: string }
  | { kind: "highlight"; highlight: Highlight }
  | { kind: "highlight-edit"; id: string; color?: string; comment?: string }
  | { kind: "highlight-delete"; id: string }
  | { kind: "pdfsource"; citekey: string; title: string; source: string; detail: string }
  | { kind: "pdfs"; items: { citekey: string; title: string; path: string; source?: string; detail?: string }[]; date: string }
  /** Add a venue, or give it another short or long name. Renaming to the name of another venue merges them. */
  | { kind: "venue"; short: string; name: string; was?: string }
  /** The dates of a venue in one year. Without any date, the ones entered before are removed. */
  | ({ kind: "venue-dates" } & OwnDates)
  /** Add a paper to review, or replace all that is known about it. */
  | { kind: "review"; review: Review }
  | { kind: "review-delete"; id: string }
  | ({ kind: "position"; citekey: string; title: string } & Position)
  /** The papers to read first, in order. Replaces the order there was. */
  | { kind: "read-next"; items: { citekey: string; title: string }[] }
  | { kind: "project"; name: string }
  | { kind: "assign"; citekey: string; title: string; project: string; on: boolean };

export interface SearchOptions {
  text?: string;
  read?: number | null;
  project?: string | null;
  /** Short venue name, e.g. "CVPR". */
  venue?: string | null;
  year?: number | null;
  tag?: string | null;
  /** official | arxiv | submission | unknown | none (no PDF) */
  pdf?: string | null;
  limit?: number;
  /** Search the text in the paper's own fields only, not in its notes and highlights. */
  own?: boolean;
}

export interface Facet {
  value: string;
  count: number;
}

export const SEP = "\u001f";

/** Lowercase letters and digits only, to compare titles. */
export function normTitle(title: string): string {
  return title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

export function splitList(value: string | null | undefined): string[] {
  return (value ?? "")
    .split(/[,;]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Citekeys of the papers whose note contains the word. */
function notesWith(word: string): string[] {
  const w = word.toLowerCase();
  return [...Library.notes].filter(([, text]) => text.toLowerCase().includes(w)).map(([citekey]) => citekey);
}

export class Library {
  private constructor(private db: Database) {}

  /** Text of every note, by citekey (notes live in OneDrive, not in the DB); set by main. */
  static notes: ReadonlyMap<string, string> = new Map();

  static async open(bytes: Uint8Array): Promise<Library> {
    const SQL = await sqlJs();
    const db = new SQL.Database(bytes);
    const tables = db.exec("SELECT name FROM sqlite_master WHERE type='table'");
    const names = new Set((tables[0]?.values ?? []).map((r) => String(r[0])));
    if (!names.has("articles") || !names.has("interest")) {
      db.close();
      throw new Error("This file does not look like your reference database (no articles/interest tables).");
    }
    const lib = new Library(db);
    lib.ensureSchema();
    lib.syncVenues();
    // short_venue(venue) is used to group and filter by venue acronym.
    db.create_function("short_venue", (v: string | null) => shortVenue(v));
    return lib;
  }

  private renames = new Map<string, string>();

  /** The change with the paper's present citekey, if it was made before tools/unique_citekeys.py renamed it. */
  private renamed<T extends { citekey: string; title: string }>(p: T): T {
    const citekey = this.renames.get(JSON.stringify([p.citekey, p.title]));
    return citekey ? { ...p, citekey } : p;
  }

  private withRenames(c: Change): Change {
    if (!this.renames.size) return c;
    if (c.kind === "add") return { ...c, article: this.renamed(c.article) };
    if (c.kind === "highlight") return { ...c, highlight: this.renamed(c.highlight) };
    if (c.kind === "pdfs") return { ...c, items: c.items.map((i) => this.renamed(i)) };
    if (c.kind === "read-next") return { ...c, items: c.items.map((i) => this.renamed(i)) };
    return "citekey" in c ? this.renamed(c) : c;
  }

  private ensureSchema(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS pdf_files(
        citekey TEXT, title TEXT, path TEXT, added TEXT,
        PRIMARY KEY(citekey, title));
      CREATE TABLE IF NOT EXISTS projects(
        id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL);
      CREATE TABLE IF NOT EXISTS highlights(
        id TEXT PRIMARY KEY, citekey TEXT, title TEXT, page INTEGER, rects TEXT,
        text TEXT, color TEXT, comment TEXT, created TEXT, pdf TEXT, type TEXT, data TEXT);
      CREATE TABLE IF NOT EXISTS highlights_deleted(id TEXT PRIMARY KEY);
      CREATE INDEX IF NOT EXISTS highlights_paper ON highlights(citekey, title);
      CREATE TABLE IF NOT EXISTS article_projects(
        citekey TEXT, title TEXT, project_id INTEGER REFERENCES projects(id),
        PRIMARY KEY(citekey, title, project_id));
      CREATE TABLE IF NOT EXISTS citekey_renames(
        old TEXT, title TEXT, new TEXT, PRIMARY KEY(old, title));
      CREATE TABLE IF NOT EXISTS venues(short TEXT PRIMARY KEY, name TEXT);
      CREATE TABLE IF NOT EXISTS venue_aliases(alias TEXT PRIMARY KEY, short TEXT);
      CREATE TABLE IF NOT EXISTS venue_dates(
        venue TEXT, year INTEGER, abstract TEXT, paper TEXT, start TEXT, end TEXT, place TEXT, link TEXT,
        PRIMARY KEY(venue, year));
      CREATE TABLE IF NOT EXISTS reviews(
        id TEXT PRIMARY KEY, title TEXT, venue TEXT, year INTEGER, number TEXT, due TEXT,
        status TEXT, link TEXT, base TEXT, pdf INTEGER, added TEXT);
      CREATE TABLE IF NOT EXISTS reading(
        citekey TEXT, title TEXT, page INTEGER, pages INTEGER, opened TEXT, PRIMARY KEY(citekey, title));
      CREATE TABLE IF NOT EXISTS read_next(
        citekey TEXT, title TEXT, rank INTEGER, PRIMARY KEY(citekey, title));
    `);
    for (const [short, name] of Object.entries(LONG_NAMES)) {
      // Not one that was renamed to something else.
      this.db.run("INSERT OR IGNORE INTO venues SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM venue_aliases WHERE alias = ?)", [short, name, short.toLowerCase()]);
    }
    for (const r of this.rows<{ old: string; title: string; new: string }>("SELECT old, title, new FROM citekey_renames")) {
      this.renames.set(JSON.stringify([r.old, r.title]), r.new);
    }
    // Columns added after the table was first created.
    const has = new Set(this.rows<{ name: string }>("PRAGMA table_info(highlights)").map((c) => c.name));
    for (const col of ["pdf", "type", "data"]) if (!has.has(col)) this.db.run(`ALTER TABLE highlights ADD COLUMN ${col} TEXT`);
    const cols = new Set(this.rows<{ name: string }>("PRAGMA table_info(pdf_files)").map((c) => c.name));
    for (const col of ["source", "source_detail"]) {
      if (!cols.has(col)) this.db.run(`ALTER TABLE pdf_files ADD COLUMN ${col} TEXT`);
    }
  }

  /** Tell shortVenue() about the names in this library. */
  private syncVenues(): void {
    const names = new Map<string, string>();
    const venues = this.rows<{ short: string; name: string | null }>("SELECT short, name FROM venues");
    for (const v of venues) if (v.name) names.set(v.name.toLowerCase(), v.short);
    for (const a of this.rows<{ alias: string; short: string }>("SELECT alias, short FROM venue_aliases")) names.set(a.alias, a.short);
    for (const v of venues) names.set(v.short.toLowerCase(), v.short);
    setKnownVenues(names);
  }

  /** Every venue: the ones papers have, and the ones in the table. Most papers first. */
  venueList(): { short: string; name: string; count: number }[] {
    const list = new Map(this.rows<{ short: string; name: string | null }>("SELECT short, name FROM venues").map((v) => [v.short, { short: v.short, name: v.name ?? "", count: 0 }]));
    for (const { value, count } of this.venues()) {
      const v = list.get(value);
      if (v) v.count = count;
      else list.set(value, { short: value, name: "", count });
    }
    return [...list.values()].sort((a, b) => b.count - a.count || a.short.localeCompare(b.short));
  }

  /** Dates of venues entered in the app. */
  venueDates(): OwnDates[] {
    return this.rows<OwnDates>("SELECT venue, year, abstract, paper, start, end, place, link FROM venue_dates");
  }

  private setVenueDates(d: OwnDates): void {
    this.db.run("DELETE FROM venue_dates WHERE venue = ? AND year = ?", [d.venue, d.year]);
    if (!d.abstract && !d.paper && !d.start) return;
    this.db.run("INSERT INTO venue_dates (venue, year, abstract, paper, start, end, place, link) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [
      d.venue, d.year, d.abstract, d.paper, d.start, d.end, d.place, d.link,
    ]);
  }

  /** Folders holding the papers' PDFs, e.g. "PDFs/CVPR-2024", with how many are in each (letters included). */
  pdfFolders(root: string): Facet[] {
    const count = new Map<string, number>();
    for (const { path } of this.rows<{ path: string }>("SELECT path FROM pdf_files WHERE path IS NOT NULL")) {
      if (!path.startsWith(`${root}/`)) continue;
      const name = path.slice(root.length + 1).split("/");
      if (name.length > 1) count.set(`${root}/${name[0]}`, (count.get(`${root}/${name[0]}`) ?? 0) + 1);
    }
    return [...count].map(([value, n]) => ({ value, count: n })).sort((a, b) => a.value.localeCompare(b.value));
  }

  /** How many papers have a PDF recorded under this venue. */
  venuePdfs(short: string): number {
    return Number(
      this.value(
        "SELECT COUNT(*) FROM articles a JOIN pdf_files pf ON pf.citekey = a.citekey AND pf.title = a.title WHERE short_venue(a.venue) = ?",
        [short],
      ),
    );
  }

  private setVenue({ short, name, was }: { short: string; name: string; was?: string }): void {
    this.db.run("DELETE FROM venue_aliases WHERE alias = ?", [short.toLowerCase()]);
    if (was && was !== short) {
      this.db.run("UPDATE venue_aliases SET short = ? WHERE short = ?", [short, was]);
      this.db.run("INSERT OR REPLACE INTO venue_aliases (alias, short) VALUES (?, ?)", [was.toLowerCase(), short]);
      this.db.run("DELETE FROM venues WHERE short = ?", [was]);
      this.db.run("UPDATE OR REPLACE venue_dates SET venue = ? WHERE venue = ?", [short, was]);
    }
    this.db.run("INSERT OR REPLACE INTO venues (short, name) VALUES (?, ?)", [short, name]);
    this.syncVenues();
  }

  private rows<T>(sql: string, params: SqlValue[] = []): T[] {
    const stmt = this.db.prepare(sql);
    stmt.bind(params);
    const out: T[] = [];
    while (stmt.step()) out.push(stmt.getAsObject() as T);
    stmt.free();
    return out;
  }

  private value(sql: string, params: SqlValue[] = []): SqlValue | undefined {
    return this.rows<Record<string, SqlValue>>(sql, params).map((r) => Object.values(r)[0])[0];
  }

  private statusCounts: { version: number; list: Status[] } | null = null;

  /** Counted once until the library changes: it goes over every paper, and each card in the list needs the statuses. */
  statuses(): Status[] {
    if (this.statusCounts?.version !== this.version) {
      const list = this.rows<Status>(
        `SELECT i.read AS read, i.meaning AS meaning, COUNT(a.citekey) AS count
           FROM interest i LEFT JOIN articles a ON a.read = i.read
          GROUP BY i.read ORDER BY i.read`,
      );
      this.statusCounts = { version: this.version, list };
    }
    return this.statusCounts!.list;
  }

  projects(): Project[] {
    return this.rows<Project>(
      `SELECT p.id, p.name, COUNT(ap.citekey) AS count
         FROM projects p LEFT JOIN article_projects ap ON ap.project_id = p.id
        GROUP BY p.id ORDER BY p.name COLLATE NOCASE`,
    );
  }

  allTags(): string[] {
    const set = new Set<string>();
    for (const r of this.rows<{ tags: string }>("SELECT DISTINCT tags FROM articles WHERE tags IS NOT NULL AND tags != ''")) {
      for (const t of splitList(r.tags)) set.add(t);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }

  total(): number {
    return Number(this.value("SELECT COUNT(*) FROM articles"));
  }

  private static SELECT = `
    SELECT a.citekey, a.title, a.authors, a.venue, a.year, a.read, a.link,
           a.PDF_link AS pdf_link, a.tags, f.name AS filename, pf.path AS pdf_path,
           pf.source AS pdf_source, pf.source_detail AS pdf_source_detail,
           (SELECT group_concat(p.name, char(31)) FROM article_projects ap
              JOIN projects p ON p.id = ap.project_id
             WHERE ap.citekey = a.citekey AND ap.title = a.title) AS projects
      FROM articles a
      LEFT JOIN filenames f ON f.citekey = a.citekey AND f.title = a.title
      LEFT JOIN pdf_files pf ON pf.citekey = a.citekey AND pf.title = a.title`;

  /** Venues (short names) and years, with paper counts, for the sidebar. */
  venues(): Facet[] {
    return this.rows<Facet>(
      `SELECT short_venue(venue) AS value, COUNT(*) AS count FROM articles
        WHERE venue IS NOT NULL AND venue != '' GROUP BY 1 ORDER BY count DESC, value`,
    );
  }

  years(): Facet[] {
    return this.rows<Facet>(
      "SELECT CAST(year AS TEXT) AS value, COUNT(*) AS count FROM articles WHERE year IS NOT NULL GROUP BY year ORDER BY year DESC",
    );
  }

  tagCounts(): Facet[] {
    const counts = new Map<string, number>();
    for (const r of this.rows<{ tags: string }>("SELECT tags FROM articles WHERE tags IS NOT NULL AND tags != ''")) {
      for (const t of splitList(r.tags)) counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    return [...counts].map(([value, count]) => ({ value, count })).sort((a, b) => a.value.localeCompare(b.value));
  }

  /** PDFs by source, for the sidebar. */
  pdfSources(): Facet[] {
    return this.rows<Facet>(
      `SELECT CASE WHEN pf.path IS NULL THEN 'none' ELSE COALESCE(pf.source, 'unchecked') END AS value, COUNT(*) AS count
         FROM articles a LEFT JOIN pdf_files pf ON pf.citekey = a.citekey AND pf.title = a.title
        GROUP BY 1`,
    );
  }

  private where({ text = "", read = null, project = null, venue = null, year = null, tag = null, pdf = null, own = false }: SearchOptions): [string, SqlValue[]] {
    const where: string[] = [];
    const params: SqlValue[] = [];
    for (const word of text.trim().split(/\s+/).filter(Boolean)) {
      const like = `%${word}%`;
      if (own) {
        where.push("(a.title LIKE ? OR a.authors LIKE ? OR a.citekey LIKE ? OR a.venue LIKE ? OR a.tags LIKE ? OR a.year = ?)");
        params.push(like, like, like, like, like, Number(word) || null);
        continue;
      }
      where.push(`(a.title LIKE ? OR a.authors LIKE ? OR a.citekey LIKE ? OR a.venue LIKE ? OR a.tags LIKE ?
        OR a.citekey IN (SELECT value FROM json_each(?))
        OR (a.citekey, a.title) IN (SELECT citekey, title FROM highlights WHERE text LIKE ? OR comment LIKE ?))`);
      params.push(like, like, like, like, like, JSON.stringify(notesWith(word)), like, like);
    }
    if (read !== null) {
      where.push("a.read = ?");
      params.push(read);
    }
    if (venue) {
      where.push("short_venue(a.venue) = ?");
      params.push(venue);
    }
    if (year) {
      where.push("a.year = ?");
      params.push(year);
    }
    if (tag) {
      // Tags are stored "a, b, c" (older rows may use ";").
      where.push("(',' || replace(replace(a.tags, ';', ','), ', ', ',') || ',') LIKE ?");
      params.push(`%,${tag},%`);
    }
    if (pdf) {
      const sub = "(SELECT CASE WHEN pf.path IS NULL THEN 'none' ELSE COALESCE(pf.source, 'unchecked') END FROM pdf_files pf WHERE pf.citekey = a.citekey AND pf.title = a.title)";
      where.push(`COALESCE(${sub}, 'none') = ?`);
      params.push(pdf);
    }
    if (project) {
      where.push(`EXISTS (SELECT 1 FROM article_projects ap JOIN projects p ON p.id = ap.project_id
                   WHERE ap.citekey = a.citekey AND ap.title = a.title AND p.name = ?)`);
      params.push(project);
    }
    return [where.length ? "WHERE " + where.join(" AND ") : "", params];
  }

  /** The newest papers that match, and how many match in all. */
  find(opts: SearchOptions): { papers: Article[]; total: number } {
    const [where, params] = this.where(opts);
    // Go over the library once, and look up the rest only for the papers to show.
    const found = this.rows<{ id: number; total: number }>(
      `SELECT a.rowid AS id, COUNT(*) OVER () AS total FROM articles a ${where} ORDER BY a.year DESC, a.title LIMIT ?`,
      [...params, opts.limit ?? 100],
    );
    const papers = this.rows<Article>(`${Library.SELECT} WHERE a.rowid IN (SELECT value FROM json_each(?)) ORDER BY a.year DESC, a.title`, [
      JSON.stringify(found.map((f) => f.id)),
    ]);
    return { papers, total: found[0]?.total ?? 0 };
  }

  search(opts: SearchOptions): Article[] {
    return this.find(opts).papers;
  }

  count(opts: SearchOptions): number {
    const [where, params] = this.where(opts);
    return Number(this.value(`SELECT COUNT(*) FROM articles a ${where}`, params));
  }

  get(citekey: string, title: string): Article | undefined {
    return this.rows<Article>(`${Library.SELECT} WHERE a.citekey = ? AND a.title = ?`, [citekey, title])[0];
  }

  highlights(citekey: string, title: string): Highlight[] {
    return this.rows<Record<string, SqlValue>>(
      "SELECT * FROM highlights WHERE citekey = ? AND title = ? ORDER BY page, created",
      [citekey, title],
    ).map((r) => ({ ...(r as unknown as Highlight), rects: JSON.parse(String(r.rects ?? "[]")) }));
  }

  /** All those kept under a key, whatever the title was. */
  highlightsUnder(citekey: string): Highlight[] {
    return this.rows<{ rects: string }>("SELECT * FROM highlights WHERE citekey = ?", [citekey]).map((r) => ({ ...(r as unknown as Highlight), rects: JSON.parse(r.rects ?? "[]") }));
  }

  /** The highlights with every one of these words, in their text or their comment, the last made first. */
  findHighlights(words: string[]): Highlight[] {
    if (!words.length) return [];
    return this.rows<Record<string, SqlValue>>(
      `SELECT * FROM highlights h WHERE ${words.map(() => "(text LIKE ? OR comment LIKE ?)").join(" AND ")}
          AND NOT EXISTS (SELECT 1 FROM highlights c WHERE c.id = 'copy-' || h.id AND c.citekey = h.citekey AND c.title = h.title)
          AND NOT EXISTS (SELECT 1 FROM highlights_deleted d WHERE d.id = 'copy-' || h.id)
        ORDER BY created DESC`,
      words.flatMap((w) => [`%${w}%`, `%${w}%`]),
    ).map((r) => ({ ...(r as unknown as Highlight), rects: JSON.parse(String(r.rects ?? "[]")) }));
  }

  /** The highlights to list for a paper: a copy on the main PDF (see carry.ts) stands for its original on another version. */
  paperHighlights(citekey: string, title: string): Highlight[] {
    const all = this.highlights(citekey, title);
    const ids = new Set(all.map((h) => h.id));
    return all.filter((h) => !ids.has(`copy-${h.id}`) && !this.highlightDeleted(`copy-${h.id}`));
  }

  /** Whether a highlight was deleted, so that it isn't copied from another version of the PDF again. */
  highlightDeleted(id: string): boolean {
    return this.value("SELECT 1 FROM highlights_deleted WHERE id = ?", [id]) !== undefined;
  }

  /** The deleted ones whose id starts like this. */
  deletedUnder(start: string): string[] {
    return this.rows<{ id: string }>("SELECT id FROM highlights_deleted WHERE substr(id, 1, ?) = ?", [start.length, start]).map((r) => r.id);
  }

  position(citekey: string, title: string): Position | undefined {
    return this.rows<Position>("SELECT page, pages, opened FROM reading WHERE citekey = ? AND title = ?", [citekey, title])[0];
  }

  /** The paper read last, unless it was finished or set aside since. */
  current(): (Article & Position) | undefined {
    const last = this.rows<{ citekey: string; title: string } & Position>(
      `SELECT r.* FROM reading r JOIN articles a ON a.citekey = r.citekey AND a.title = r.title
        WHERE a.read IN (-1, 0, 2, 5) ORDER BY r.opened DESC LIMIT 1`,
    )[0];
    const a = last && this.get(last.citekey, last.title);
    return a && { ...a, page: last.page, pages: last.pages, opened: last.opened };
  }

  /** Papers to read: the ones put in order first, then the newest. */
  toRead(limit: number): Article[] {
    return this.rows<Article>(
      `${Library.SELECT} LEFT JOIN read_next n ON n.citekey = a.citekey AND n.title = a.title
        WHERE a.read = ? ORDER BY n.rank IS NULL, n.rank, a.year DESC, a.title LIMIT ?`,
      [TO_READ, limit],
    );
  }

  /** How many of them were put in order. */
  ordered(): number {
    return Number(
      this.value("SELECT COUNT(*) FROM read_next n JOIN articles a ON a.citekey = n.citekey AND a.title = n.title WHERE a.read = ?", [TO_READ]),
    );
  }

  /** Papers to review, the first deadline first. */
  reviews(): Review[] {
    return this.rows<Record<string, SqlValue>>("SELECT * FROM reviews ORDER BY due = '', due, venue, number, added").map((r) => ({
      ...(r as unknown as Review),
      pdf: !!r.pdf,
    }));
  }

  byCitekey(citekey: string): Article | undefined {
    return this.rows<Article>(`${Library.SELECT} WHERE a.citekey = ? LIMIT 1`, [citekey])[0];
  }

  /** Papers to suggest while typing a citation: citekeys starting with the text first, then papers already sorted. */
  citeSearch(text: string, limit = 12): Article[] {
    const q = text.replace(/[\\%_]/g, "\\$&");
    return this.rows<Article>(
      `${Library.SELECT} WHERE a.citekey LIKE ? ESCAPE '\\'
        ORDER BY a.citekey LIKE ? ESCAPE '\\' DESC, a.read != 0 DESC, a.year DESC, a.citekey LIMIT ?`,
      [`%${q}%`, `${q}%`, limit],
    );
  }

  /** Whether a citekey is taken. Case is ignored: notes and PDFs are named by citekey, and on a Mac or OneDrive a.pdf is A.pdf. */
  hasCitekey(citekey: string): boolean {
    return this.value("SELECT 1 FROM articles WHERE citekey = ? COLLATE NOCASE LIMIT 1", [citekey]) !== undefined;
  }

  /** Every title in comparable form. Built once: comparing ~50k titles is cheap, preparing them isn't. */
  private titles: { citekey: string; title: string; norm: string }[] | null = null;

  private titleIndex() {
    this.titles ??= this.rows<{ citekey: string; title: string }>("SELECT citekey, title FROM articles").map((r) => ({
      ...r,
      norm: normTitle(r.title ?? ""),
    }));
    return this.titles;
  }

  private getAll(list: { citekey: string; title: string }[]): Article[] {
    return list.map((r) => this.get(r.citekey, r.title)).filter((a) => a !== undefined);
  }

  /** Papers that are probably the same one: same citekey or same title. */
  findDuplicates(citekey: string, title: string): Article[] {
    const found = this.rows<Article>(`${Library.SELECT} WHERE a.citekey = ?`, [citekey]);
    return [...found, ...this.byNormTitle([normTitle(title)]).filter((a) => !found.some((f) => f.citekey === a.citekey && f.title === a.title))];
  }

  /** Papers whose title is one of these, as given by normTitle(). */
  byNormTitle(norms: string[]): Article[] {
    const wanted = new Set(norms.filter(Boolean));
    return wanted.size ? this.getAll(this.titleIndex().filter((t) => wanted.has(t.norm))) : [];
  }

  /** Papers whose title is in this text (also from normTitle()): the longest title, in all its versions. */
  titlesInside(text: string, minLength: number): Article[] {
    if (!text) return [];
    let best: { citekey: string; title: string; norm: string }[] = [];
    for (const t of this.titleIndex()) {
      if (t.norm.length < Math.max(minLength, best[0]?.norm.length ?? 0) || !text.includes(t.norm)) continue;
      if (t.norm === best[0]?.norm) best.push(t);
      else if (t.norm.length > (best[0]?.norm.length ?? 0)) best = [t];
    }
    return this.getAll(best);
  }

  /** Papers whose title has nearly the same words, closest first. */
  similarTitles(title: string, limit = 3): Article[] {
    const words = (s: string) => new Set(s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean));
    const mine = words(title);
    if (mine.size < 4) return [];
    const length = normTitle(title).length;
    const close: { citekey: string; title: string; score: number }[] = [];
    for (const t of this.titleIndex()) {
      if (t.norm.length < length * 0.6 || t.norm.length > length * 1.6) continue;
      const theirs = words(t.title);
      let common = 0;
      for (const w of theirs) if (mine.has(w)) common++;
      const score = common / (mine.size + theirs.size - common);
      if (score >= 0.7) close.push({ citekey: t.citekey, title: t.title, score });
    }
    return this.getAll(close.sort((a, b) => b.score - a.score).slice(0, limit));
  }

  /** Papers a PDF with this name (without .pdf) belongs to: a citekey or the crawler's file name. */
  byFileName(name: string): Article[] {
    return this.rows<Article>(`${Library.SELECT} WHERE a.citekey = ? COLLATE NOCASE OR f.name = ? COLLATE NOCASE`, [name, name]);
  }

  /** Papers whose page or online PDF has this arXiv id or DOI in its address. */
  byLink(id: string): Article[] {
    const like = `%${id.replace(/[\\%_]/g, "\\$&")}%`;
    return this.rows<Article>(`${Library.SELECT} WHERE a.link LIKE ? ESCAPE '\\' OR a.PDF_link LIKE ? ESCAPE '\\'`, [like, like]);
  }

  /**
   * Which papers a PDF's file name (without .pdf, in lower case) can belong to. A name is a citekey,
   * an old citekey, or the crawler's file name, and those can clash: Li2025MaRSAF was the crawler's name
   * for one paper and, but for its capitals, the citekey of another. All papers whose names clash,
   * directly or through another paper, come together, so the caller can look inside the PDF.
   */
  pdfNameIndex(): Map<string, Article[]> {
    const all = this.rows<Article>(Library.SELECT);
    const old = new Map<string, string>();
    for (const [key, now] of this.renames) old.set(now, (JSON.parse(key) as string[])[0]);
    const namesOf = (a: Article) => [a.citekey, a.filename, old.get(a.citekey)].filter(Boolean).map((n) => n!.toLowerCase());
    const direct = new Map<string, Article[]>();
    for (const a of all) for (const n of new Set(namesOf(a))) direct.set(n, [...(direct.get(n) ?? []), a]);
    const index = new Map(direct);
    for (const [name, papers] of direct) {
      if (papers.length < 2) continue;
      const group = new Set(papers);
      for (const a of group) for (const n of namesOf(a)) for (const b of direct.get(n)!) group.add(b);
      for (const a of group) for (const n of namesOf(a)) index.set(n, [...group]);
      index.set(name, [...group]);
    }
    return index;
  }

  /** How many papers share their citekey with another one (upper/lower case ignored). */
  sharedCitekeys(): number {
    return Number(this.value("SELECT COALESCE(SUM(n), 0) FROM (SELECT COUNT(*) AS n FROM articles GROUP BY lower(citekey) HAVING n > 1)"));
  }

  /** Goes up with every change, so views know when to look papers up again. */
  version = 0;

  apply(original: Change): void {
    const change = this.withRenames(original);
    this.version++;
    switch (change.kind) {
      case "status":
        this.db.run("UPDATE articles SET read = ? WHERE citekey = ? AND title = ?", [
          change.read,
          change.citekey,
          change.title,
        ]);
        break;
      case "tags":
        this.db.run("UPDATE articles SET tags = ? WHERE citekey = ? AND title = ?", [
          change.tags.length ? change.tags.join(", ") : null,
          change.citekey,
          change.title,
        ]);
        break;
      case "details":
        this.db.run("UPDATE articles SET venue = ?, year = ? WHERE citekey = ? AND title = ?", [
          change.venue || null,
          change.year || null,
          change.citekey,
          change.title,
        ]);
        break;
      case "add": {
        const a = change.article;
        this.titles = null;
        this.db.run(
          `INSERT OR IGNORE INTO articles
             (citekey, read, title, authors, link, venue, year, PDF_link, tags, insertion_type, insertion_date)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'app', ?)`,
          [
            a.citekey,
            a.read,
            a.title,
            a.authors.join(", "),
            a.link || null,
            a.venue || null,
            a.year || null,
            a.pdf_link || null,
            a.tags.length ? a.tags.join(", ") : null,
            change.date,
          ],
        );
        this.db.run("INSERT OR IGNORE INTO filenames (citekey, title, name) VALUES (?, ?, ?)", [
          a.citekey,
          a.title,
          a.citekey,
        ]);
        break;
      }
      case "pdf":
        this.setPdf(change, change.date);
        break;
      case "highlight": {
        const h = change.highlight;
        this.db.run(
          `INSERT OR REPLACE INTO highlights (id, citekey, title, page, rects, text, color, comment, created, pdf, type, data)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [h.id, h.citekey, h.title, h.page, JSON.stringify(h.rects), h.text, h.color, h.comment, h.created, h.pdf ?? null, h.type ?? null, h.data ?? null],
        );
        this.db.run("DELETE FROM highlights_deleted WHERE id = ?", [h.id]);
        break;
      }
      case "highlight-edit":
        if (change.color !== undefined) this.db.run("UPDATE highlights SET color = ? WHERE id = ?", [change.color, change.id]);
        if (change.comment !== undefined) this.db.run("UPDATE highlights SET comment = ? WHERE id = ?", [change.comment, change.id]);
        break;
      case "highlight-delete":
        this.db.run("DELETE FROM highlights WHERE id = ?", [change.id]);
        this.db.run("INSERT OR IGNORE INTO highlights_deleted (id) VALUES (?)", [change.id]);
        break;
      case "pdfsource":
        this.db.run("UPDATE pdf_files SET source = ?, source_detail = ? WHERE citekey = ? AND title = ?", [
          change.source,
          change.detail || null,
          change.citekey,
          change.title,
        ]);
        break;
      case "pdfs":
        this.db.run("BEGIN");
        for (const item of change.items) this.setPdf(item, change.date);
        this.db.run("COMMIT");
        break;
      case "venue":
        this.setVenue(change);
        break;
      case "venue-dates":
        this.setVenueDates(change);
        break;
      case "review": {
        const r = change.review;
        this.db.run(
          `INSERT OR REPLACE INTO reviews (id, title, venue, year, number, due, status, link, base, pdf, added)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [r.id, r.title, r.venue, r.year, r.number, r.due, r.status, r.link, r.base, r.pdf ? 1 : 0, r.added],
        );
        break;
      }
      case "review-delete":
        this.db.run("DELETE FROM reviews WHERE id = ?", [change.id]);
        break;
      case "position":
        this.db.run("INSERT OR REPLACE INTO reading (citekey, title, page, pages, opened) VALUES (?, ?, ?, ?, ?)", [
          change.citekey, change.title, change.page, change.pages, change.opened,
        ]);
        break;
      case "read-next":
        this.db.run("DELETE FROM read_next");
        change.items.forEach((p, i) => this.db.run("INSERT OR IGNORE INTO read_next (citekey, title, rank) VALUES (?, ?, ?)", [p.citekey, p.title, i]));
        break;
      case "project":
        this.db.run("INSERT OR IGNORE INTO projects (name) VALUES (?)", [change.name]);
        break;
      case "assign":
        this.db.run("INSERT OR IGNORE INTO projects (name) VALUES (?)", [change.project]);
        if (change.on) {
          this.db.run(
            `INSERT OR IGNORE INTO article_projects (citekey, title, project_id)
             SELECT ?, ?, id FROM projects WHERE name = ?`,
            [change.citekey, change.title, change.project],
          );
        } else {
          this.db.run(
            `DELETE FROM article_projects WHERE citekey = ? AND title = ?
               AND project_id = (SELECT id FROM projects WHERE name = ?)`,
            [change.citekey, change.title, change.project],
          );
        }
        break;
    }
  }

  /** Record where a paper's PDF is. A known source is kept if the new record doesn't have one. */
  private setPdf(p: { citekey: string; title: string; path: string; source?: string; detail?: string }, date: string) {
    // No path: the paper has no PDF, e.g. because the one recorded turned out to be another paper's.
    if (!p.path) {
      this.db.run("DELETE FROM pdf_files WHERE citekey = ? AND title = ?", [p.citekey, p.title]);
      return;
    }
    this.db.run(
      `INSERT INTO pdf_files (citekey, title, path, added, source, source_detail) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(citekey, title) DO UPDATE SET path = excluded.path,
         source = COALESCE(excluded.source, pdf_files.source),
         source_detail = COALESCE(excluded.source_detail, pdf_files.source_detail)`,
      [p.citekey, p.title, p.path, date, p.source ?? null, p.detail ?? null],
    );
  }

  export(): Uint8Array {
    return this.db.export();
  }

  close(): void {
    this.db.close();
  }
}
