#!/usr/bin/env python3
"""Give every paper in the database its own citekey.

The crawler can give two papers the same citekey (Liu2024LargeLM). One of them
keeps it; the others get a letter, like the app and Better BibTeX do
(Liu2024LargeLMa). The one that keeps it is, in this order: a paper you have used
(status, tags, project, highlight, or added by hand), the one whose crawled file has
that name, the oldest one. Citekeys that only differ in upper/lower case count as
the same, because a.pdf and A.pdf are the same file on a Mac and on OneDrive.

The old citekeys are kept in the table citekey_renames, so changes made in the app
before the rename still reach the right paper.

    python3 tools/unique_citekeys.py --db database.sqlite            # only shows the list
    python3 tools/unique_citekeys.py --db database.sqlite --apply    # backs up, then renames

tools/organise_pdfs.py does this too, so you only need this script when you don't
want to touch the PDFs. Run one of them again after each crawl.
"""

from __future__ import annotations

import argparse
import json
import shutil
import sqlite3
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path


@dataclass
class Rename:
    old: str
    title: str
    new: str  # "" for a paper that was crawled again after being renamed: the new row is removed
    kept_by: str = ""  # title of the paper that keeps the citekey
    used: bool = False


def ensure_table(db: sqlite3.Connection) -> None:
    db.execute("CREATE TABLE IF NOT EXISTS citekey_renames(old TEXT, title TEXT, new TEXT, PRIMARY KEY(old, title))")


def _tables(db: sqlite3.Connection) -> set[str]:
    return {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}


def renamed(db: sqlite3.Connection) -> dict[tuple[str, str], str]:
    """(old citekey, title) -> citekey now."""
    if "citekey_renames" not in _tables(db):
        return {}
    return {(old, title): new for old, title, new in db.execute("SELECT old, title, new FROM citekey_renames")}


def used_in_changes(changes: list[dict]) -> set[tuple[str, str]]:
    """Papers with a status, tag, project, highlight… in the app's changes file."""
    out = set()
    for c in changes:
        if c["kind"] in ("pdf", "pdfs", "pdfsource", "venue"):
            continue
        p = c.get("article") or c.get("highlight") or c
        if "citekey" in p:
            out.add((p["citekey"], p["title"]))
    return out


def plan(db: sqlite3.Connection, changes: list[dict] = ()) -> list[Rename]:
    before = renamed(db)
    used = used_in_changes(changes)
    for table in ("article_projects", "highlights"):
        if table in _tables(db):
            used |= set(db.execute(f"SELECT DISTINCT citekey, title FROM {table}"))

    rows = db.execute(
        "SELECT a.citekey, a.title, a.read, a.tags, a.insertion_type, f.name FROM articles a "
        "LEFT JOIN filenames f ON f.citekey = a.citekey AND f.title = a.title ORDER BY a.rowid"
    ).fetchall()
    groups: dict[str, list[tuple]] = {}
    for r in rows:
        groups.setdefault(r[0].lower(), []).append(r)
    # A new citekey must not be the crawler's file name of another paper either.
    taken = set(groups) | {(r[5] or "").lower() for r in rows}

    out = []
    for group in groups.values():
        again = [r for r in group if before.get((r[0], r[1]), "").lower() in groups]
        out += [Rename(r[0], r[1], "") for r in again]
        group = [r for r in group if r not in again]
        if len(group) < 2:
            continue

        def is_used(r: tuple) -> bool:
            return bool(r[2] or r[3] or r[4] in ("manual", "app") or (r[0], r[1]) in used)

        # sorted() keeps the oldest first among equals.
        keeper, *others = sorted(group, key=lambda r: (not is_used(r), (r[5] or "").lower() != r[0].lower()))
        for r in others:
            new = next(k for k in _suffixes(r[0]) if k.lower() not in taken)
            taken.add(new.lower())
            out.append(Rename(r[0], r[1], new, keeper[1], is_used(r)))
    return out


def _suffixes(key: str):
    letters = "abcdefghijklmnopqrstuvwxyz"
    yield from (key + a for a in letters)
    yield from (key + a + b for a in letters for b in letters)


def apply(db: sqlite3.Connection, renames: list[Rename]) -> None:
    ensure_table(db)
    tables = [t for t in ("articles", "filenames", "pdf_files", "article_projects", "highlights") if t in _tables(db)]
    for r in renames:
        for t in tables:
            if r.new:
                db.execute(f"UPDATE {t} SET citekey = ? WHERE citekey = ? AND title = ?", (r.new, r.old, r.title))
            elif t in ("articles", "filenames"):
                db.execute(f"DELETE FROM {t} WHERE citekey = ? AND title = ?", (r.old, r.title))
        if r.new:
            db.execute("INSERT OR REPLACE INTO citekey_renames VALUES (?, ?, ?)", (r.old, r.title, r.new))


def describe(renames: list[Rename]) -> str:
    lines = []
    for r in renames:
        if r.new:
            mark = "  <- you have used this one: update it where you cite it" if r.used else ""
            lines.append(f"  {r.old} -> {r.new}: {r.title}{mark}\n      ({r.old} stays with: {r.kept_by})")
        else:
            lines.append(f"  {r.old}: crawled again, already in the library under its new citekey, row removed: {r.title}")
    return "\n".join(lines)


def load_changes(path: Path | None) -> list[dict]:
    return json.loads(path.expanduser().read_text(encoding="utf-8"))["changes"] if path else []


def backup(db_path: Path) -> Path:
    copy = db_path.with_name(f"{db_path.stem}.backup-{datetime.now():%Y%m%d-%H%M%S}{db_path.suffix}")
    shutil.copy2(db_path, copy)
    return copy


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--db", required=True, type=Path)
    ap.add_argument("--changes", type=Path, help="database.changes.json, to know which papers you have used in the app (only read)")
    ap.add_argument("--apply", action="store_true", help="rename (default: only show the list)")
    args = ap.parse_args()

    db_path = args.db.expanduser().resolve(strict=True)
    db = sqlite3.connect(db_path)
    renames = plan(db, load_changes(args.changes))
    print(describe(renames) or "Every citekey is already unique.")
    if not renames:
        return
    if args.apply:
        print(f"Database backed up to {backup(db_path)}")
        with db:
            apply(db, renames)
        print(f"{len(renames)} papers changed.")
    else:
        print(f"\n{len(renames)} papers to change. Nothing changed yet. Run again with --apply to do it.")


if __name__ == "__main__":
    main()
