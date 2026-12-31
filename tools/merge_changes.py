#!/usr/bin/env python3
"""Merge the changes made in the Reference Library app into the SQLite database.

The app saves statuses, tags, projects, highlights, PDF records, papers to
review and added papers in database.changes.json and leaves database.sqlite
alone. Run this when a Python tool needs to see them in the database itself.
Running it twice is harmless.

    python3 tools/merge_changes.py --db database.sqlite --changes database.changes.json
    python3 tools/merge_changes.py --db database.sqlite --changes database.changes.json --gzip

The database is backed up first. --gzip also writes <db>.gz, which the app can
open instead of the database and is about a third of the size to download.
"""

from __future__ import annotations

import argparse
import gzip
import json
import shutil
import sqlite3
import sys
from datetime import datetime
from pathlib import Path

import unique_citekeys
from organise_pdfs import ensure_schema as ensure_pdf_schema, ensure_venues, set_venue


def ensure_schema(db: sqlite3.Connection) -> None:
    """Same tables as ensureSchema() in src/db.ts."""
    ensure_pdf_schema(db)
    unique_citekeys.ensure_table(db)
    ensure_venues(db)
    db.execute("CREATE TABLE IF NOT EXISTS projects(id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL)")
    db.execute(
        "CREATE TABLE IF NOT EXISTS article_projects(citekey TEXT, title TEXT, "
        "project_id INTEGER REFERENCES projects(id), PRIMARY KEY(citekey, title, project_id))"
    )
    db.execute(
        "CREATE TABLE IF NOT EXISTS highlights(id TEXT PRIMARY KEY, citekey TEXT, title TEXT, page INTEGER, "
        "rects TEXT, text TEXT, color TEXT, comment TEXT, created TEXT, pdf TEXT, type TEXT, data TEXT)"
    )
    have = {r[1] for r in db.execute("PRAGMA table_info(highlights)")}
    for col in ("pdf", "type", "data"):
        if col not in have:
            db.execute(f"ALTER TABLE highlights ADD COLUMN {col} TEXT")
    db.execute("CREATE TABLE IF NOT EXISTS highlights_deleted(id TEXT PRIMARY KEY)")
    db.execute(
        "CREATE TABLE IF NOT EXISTS reviews(id TEXT PRIMARY KEY, title TEXT, venue TEXT, year INTEGER, number TEXT, "
        "due TEXT, status TEXT, link TEXT, base TEXT, pdf INTEGER, added TEXT)"
    )
    db.execute(
        "CREATE TABLE IF NOT EXISTS reading(citekey TEXT, title TEXT, page INTEGER, pages INTEGER, opened TEXT, "
        "PRIMARY KEY(citekey, title))"
    )
    db.execute("CREATE TABLE IF NOT EXISTS read_next(citekey TEXT, title TEXT, rank INTEGER, PRIMARY KEY(citekey, title))")
    db.execute("CREATE INDEX IF NOT EXISTS highlights_paper ON highlights(citekey, title)")


def set_pdf(db: sqlite3.Connection, p: dict, date: str) -> None:
    if not p["path"]:  # the paper has no PDF
        db.execute("DELETE FROM pdf_files WHERE citekey = ? AND title = ?", (p["citekey"], p["title"]))
        return
    db.execute(
        "INSERT INTO pdf_files (citekey, title, path, added, source, source_detail) VALUES (?, ?, ?, ?, ?, ?) "
        "ON CONFLICT(citekey, title) DO UPDATE SET path = excluded.path, "
        "source = COALESCE(excluded.source, pdf_files.source), "
        "source_detail = COALESCE(excluded.source_detail, pdf_files.source_detail)",
        (p["citekey"], p["title"], p["path"], date, p.get("source"), p.get("detail")),
    )


def with_renames(c: dict, renames: dict[tuple[str, str], str]) -> dict:
    """The change with citekeys as they are now. Same as withRenames() in src/db.ts."""
    def now(p: dict) -> dict:
        new = renames.get((p.get("citekey"), p.get("title")))
        return {**p, "citekey": new} if new else p

    if c["kind"] == "add":
        return {**c, "article": now(c["article"])}
    if c["kind"] == "highlight":
        return {**c, "highlight": now(c["highlight"])}
    if c["kind"] in ("pdfs", "read-next"):
        return {**c, "items": [now(i) for i in c["items"]]}
    return now(c)


def apply(db: sqlite3.Connection, c: dict) -> None:
    """Same as Library.apply() in src/db.ts."""
    kind = c["kind"]
    if kind == "status":
        db.execute("UPDATE articles SET read = ? WHERE citekey = ? AND title = ?", (c["read"], c["citekey"], c["title"]))
    elif kind == "tags":
        db.execute(
            "UPDATE articles SET tags = ? WHERE citekey = ? AND title = ?",
            (", ".join(c["tags"]) or None, c["citekey"], c["title"]),
        )
    elif kind == "details":
        db.execute(
            "UPDATE articles SET venue = ?, year = ? WHERE citekey = ? AND title = ?",
            (c["venue"] or None, c["year"] or None, c["citekey"], c["title"]),
        )
    elif kind == "add":
        a = c["article"]
        db.execute(
            "INSERT OR IGNORE INTO articles (citekey, read, title, authors, link, venue, year, PDF_link, tags, "
            "insertion_type, insertion_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'app', ?)",
            (a["citekey"], a["read"], a["title"], ", ".join(a["authors"]), a["link"] or None, a["venue"] or None,
             a["year"] or None, a["pdf_link"] or None, ", ".join(a["tags"]) or None, c["date"]),
        )
        db.execute(
            "INSERT OR IGNORE INTO filenames (citekey, title, name) VALUES (?, ?, ?)",
            (a["citekey"], a["title"], a["citekey"]),
        )
    elif kind == "pdf":
        set_pdf(db, c, c["date"])
    elif kind == "pdfs":
        for item in c["items"]:
            set_pdf(db, item, c["date"])
    elif kind == "pdfsource":
        db.execute(
            "UPDATE pdf_files SET source = ?, source_detail = ? WHERE citekey = ? AND title = ?",
            (c["source"], c["detail"] or None, c["citekey"], c["title"]),
        )
    elif kind == "highlight":
        h = c["highlight"]
        db.execute(
            "INSERT OR REPLACE INTO highlights (id, citekey, title, page, rects, text, color, comment, created, pdf, type, data) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (h["id"], h["citekey"], h["title"], h["page"], json.dumps(h["rects"], separators=(",", ":")),
             h["text"], h["color"], h["comment"], h["created"], h.get("pdf"), h.get("type"), h.get("data")),
        )
        db.execute("DELETE FROM highlights_deleted WHERE id = ?", (h["id"],))
    elif kind == "highlight-edit":
        for col in ("color", "comment"):
            if c.get(col) is not None:
                db.execute(f"UPDATE highlights SET {col} = ? WHERE id = ?", (c[col], c["id"]))
    elif kind == "highlight-delete":
        db.execute("DELETE FROM highlights WHERE id = ?", (c["id"],))
        db.execute("INSERT OR IGNORE INTO highlights_deleted (id) VALUES (?)", (c["id"],))
    elif kind == "venue":
        set_venue(db, c)
    elif kind == "venue-dates":
        db.execute("DELETE FROM venue_dates WHERE venue = ? AND year = ?", (c["venue"], c["year"]))
        if c["abstract"] or c["paper"] or c["start"]:
            db.execute(
                "INSERT INTO venue_dates (venue, year, abstract, paper, start, end, place, link) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
                tuple(c[k] for k in ("venue", "year", "abstract", "paper", "start", "end", "place", "link")),
            )
    elif kind == "review":
        r = c["review"]
        cols = ("id", "title", "venue", "year", "number", "due", "status", "link", "base", "pdf", "added")
        db.execute(f"INSERT OR REPLACE INTO reviews ({', '.join(cols)}) VALUES ({', '.join('?' * len(cols))})", [r[k] for k in cols])
    elif kind == "review-delete":
        db.execute("DELETE FROM reviews WHERE id = ?", (c["id"],))
    elif kind == "position":
        db.execute(
            "INSERT OR REPLACE INTO reading (citekey, title, page, pages, opened) VALUES (?, ?, ?, ?, ?)",
            tuple(c[k] for k in ("citekey", "title", "page", "pages", "opened")),
        )
    elif kind == "read-next":
        db.execute("DELETE FROM read_next")
        db.executemany(
            "INSERT OR IGNORE INTO read_next (citekey, title, rank) VALUES (?, ?, ?)",
            [(p["citekey"], p["title"], i) for i, p in enumerate(c["items"])],
        )
    elif kind == "project":
        db.execute("INSERT OR IGNORE INTO projects (name) VALUES (?)", (c["name"],))
    elif kind == "assign":
        db.execute("INSERT OR IGNORE INTO projects (name) VALUES (?)", (c["project"],))
        if c["on"]:
            db.execute(
                "INSERT OR IGNORE INTO article_projects (citekey, title, project_id) "
                "SELECT ?, ?, id FROM projects WHERE name = ?",
                (c["citekey"], c["title"], c["project"]),
            )
        else:
            db.execute(
                "DELETE FROM article_projects WHERE citekey = ? AND title = ? "
                "AND project_id = (SELECT id FROM projects WHERE name = ?)",
                (c["citekey"], c["title"], c["project"]),
            )
    else:
        raise ValueError(f'unknown change "{kind}": update this repository (git pull) and try again')


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--db", required=True, type=Path, help="database.sqlite")
    ap.add_argument("--changes", required=True, type=Path, help="database.changes.json, downloaded from OneDrive")
    ap.add_argument("--gzip", action="store_true", help="also write <db>.gz")
    args = ap.parse_args()

    db_path = args.db.expanduser().resolve(strict=True)
    data = json.loads(args.changes.expanduser().read_text(encoding="utf-8"))
    if data.get("version") != 1:
        sys.exit("This changes file comes from a newer version of the app: update this repository (git pull).")

    backup = db_path.with_name(f"{db_path.stem}.backup-{datetime.now():%Y%m%d-%H%M%S}{db_path.suffix}")
    shutil.copy2(db_path, backup)
    print(f"Database backed up to {backup}")

    db = sqlite3.connect(db_path)
    try:
        with db:  # all or nothing
            db.execute("BEGIN")
            ensure_schema(db)
            renames = unique_citekeys.renamed(db)
            for change in data["changes"]:
                apply(db, with_renames(change, renames))
    except ValueError as err:
        sys.exit(f"Nothing merged: {err}")
    finally:
        db.close()
    print(f"Merged {len(data['changes']):,} changes into {db_path}")

    if args.gzip:
        gz = db_path.with_name(db_path.name + ".gz")
        with open(db_path, "rb") as src, gzip.open(gz, "wb") as dst:
            shutil.copyfileobj(src, dst)
        print(f"Wrote {gz} ({gz.stat().st_size / 1e6:.1f} MB)")


if __name__ == "__main__":
    main()
