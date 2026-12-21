// The reference database (SQLite) running in the browser with sql.js (WebAssembly).

import initSqlJs, { type Database, type SqlJsStatic, type SqlValue } from "sql.js";
import wasmUrl from "sql.js/dist/sql-wasm.wasm?url";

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
}

export interface Status {
  read: number;
  meaning: string;
  count: number;
}

/**
 * A change made in the app. Changes are kept as a list so they can be
 * re-applied on top of a newer copy of the database if another device saved
 * in the meantime, instead of overwriting that device's work.
 */
export type Change = { kind: "status"; citekey: string; title: string; read: number };

export interface SearchOptions {
  text?: string;
  read?: number | null;
  limit?: number;
}

export class Library {
  private constructor(private db: Database) {}

  static async open(bytes: Uint8Array): Promise<Library> {
    const SQL = await sqlJs();
    const db = new SQL.Database(bytes);
    const tables = db.exec("SELECT name FROM sqlite_master WHERE type='table'");
    const names = new Set((tables[0]?.values ?? []).map((r) => String(r[0])));
    if (!names.has("articles") || !names.has("interest")) {
      db.close();
      throw new Error("This file does not look like your reference database (no articles/interest tables).");
    }
    return new Library(db);
  }

  private rows<T>(sql: string, params: SqlValue[] = []): T[] {
    const stmt = this.db.prepare(sql);
    stmt.bind(params);
    const out: T[] = [];
    while (stmt.step()) out.push(stmt.getAsObject() as T);
    stmt.free();
    return out;
  }

  statuses(): Status[] {
    return this.rows<Status>(
      `SELECT i.read AS read, i.meaning AS meaning, COUNT(a.citekey) AS count
         FROM interest i LEFT JOIN articles a ON a.read = i.read
        GROUP BY i.read ORDER BY i.read`,
    );
  }

  total(): number {
    return Number(this.db.exec("SELECT COUNT(*) FROM articles")[0].values[0][0]);
  }

  search({ text = "", read = null, limit = 100 }: SearchOptions): Article[] {
    const where: string[] = [];
    const params: SqlValue[] = [];
    for (const word of text.trim().split(/\s+/).filter(Boolean)) {
      where.push("(a.title LIKE ? OR a.authors LIKE ? OR a.citekey LIKE ? OR a.venue LIKE ? OR a.tags LIKE ?)");
      const like = `%${word}%`;
      params.push(like, like, like, like, like);
    }
    if (read !== null) {
      where.push("a.read = ?");
      params.push(read);
    }
    params.push(limit);
    return this.rows<Article>(
      `SELECT a.citekey, a.title, a.authors, a.venue, a.year, a.read, a.link,
              a.PDF_link AS pdf_link, a.tags, f.name AS filename
         FROM articles a
         LEFT JOIN filenames f ON f.citekey = a.citekey AND f.title = a.title
        ${where.length ? "WHERE " + where.join(" AND ") : ""}
        ORDER BY a.year DESC, a.title
        LIMIT ?`,
      params,
    );
  }

  apply(change: Change): void {
    if (change.kind === "status") {
      this.db.run("UPDATE articles SET read = ? WHERE citekey = ? AND title = ?", [
        change.read,
        change.citekey,
        change.title,
      ]);
    }
  }

  export(): Uint8Array {
    return this.db.export();
  }

  close(): void {
    this.db.close();
  }
}
