#!/usr/bin/env python3
"""Organise a local folder of PDFs for the Reference Library app, before uploading it.

For every PDF under --root it:
  1. finds the paper in the database (file name = citekey or crawler file name,
     otherwise the title printed on page 1),
  2. works out where it should live: <VENUE>-<YEAR>/<citekey>.pdf,
  3. labels its source: PDFs in a venue folder (CVPR-2024, VLDB-v17, …) were
     downloaded from the venue by the crawler, so they are "official". The others
     (Others, _Scratch, …) are "to check": page 1 is read to suggest what they
     are (arXiv copy, submission…), and you confirm in the app,
  4. records the PDF's path and source in the database (table pdf_files).

Nothing is changed unless you pass --apply. Without it, the script prints the
plan and writes it to a CSV report.

    pip install pypdf
    python3 tools/organise_pdfs.py --root ~/References-Scratch --db ~/References-Scratch/overview.sqlite
    python3 tools/organise_pdfs.py --root ~/References-Scratch --db ~/References-Scratch/overview.sqlite --apply

Then upload the contents of --root into OneDrive "Apps/Reference Library/PDFs/"
and the database to "Apps/Reference Library/overview.sqlite".
"""

from __future__ import annotations

import argparse
import csv
import json
import os
import re
import shutil
import sqlite3
import sys
import unicodedata
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

SHARED = Path(__file__).resolve().parent.parent / "shared"
SKIP_DIRS = {"_Backups", "_BibTeX"}
KIND_RANK = {"official": 0, "arxiv": 1, "submission": 2, "unknown": 3, "tocheck": 4}
NOT_VENUE_FOLDERS = {"others"}


def from_venue_folder(rel: Path) -> bool:
    """True for PDFs under a crawled venue folder like CVPR-2024 or VLDB-v17."""
    top = rel.parts[0] if len(rel.parts) > 1 else ""
    return bool(top) and not top.startswith(("_", ".")) and top.lower() not in NOT_VENUE_FOLDERS


# ---------- Rules shared with the app ----------

def _flags(f: str) -> int:
    return re.I if "i" in f else 0


VENUE_RULES = [(re.compile(p, _flags(f)), name) for p, f, name in json.loads((SHARED / "venues.json").read_text())["rules"]]
_src = json.loads((SHARED / "pdf-sources.json").read_text())
ARXIV = re.compile(_src["arxiv"])
OFFICIAL = [(re.compile(p, _flags(f)), label) for p, f, label in _src["official"]]
SUBMISSION = [(re.compile(p, _flags(f)), label) for p, f, label in _src["submission"]]


def short_venue(venue: str | None) -> str:
    v = (venue or "").strip()
    if not v:
        return ""
    for rx, name in VENUE_RULES:
        if rx.search(v):
            return name
    return v


def folder_for(venue: str | None, year: int | None) -> str:
    """Same as pdfFolderFor() in src/lookup.ts, without the PDFs/ prefix."""
    v = re.sub(r'[\\/:*?"<>|]+', " ", short_venue(venue) or "Other")
    v = re.sub(r"\s+", " ", v).strip()
    return f"{v}-{year or 'unknown'}"


def _first(rules, text: str) -> str | None:
    for rx, label in rules:
        m = rx.search(text)
        if m:
            out = re.sub(r"\{(\d)\}", lambda g: m.group(int(g.group(1))) or "", label)
            return re.sub(r"\s+", " ", out).strip()
    return None


def classify(text: str) -> tuple[str, str]:
    """Same as classifyText() in src/pdfsource.ts."""
    text = re.sub(r"\s+", " ", text)
    official = _first(OFFICIAL, text)
    arxiv = ARXIV.search(text)
    if arxiv:
        ident = f"arXiv {arxiv.group(1)}{arxiv.group(2) or ''}"
        return "arxiv", f"{ident}, text of {official}" if official else ident
    if official:
        return "official", official
    submission = _first(SUBMISSION, text)
    if submission:
        return "submission", submission
    return "unknown", ""


def norm(s: str) -> str:
    s = unicodedata.normalize("NFKD", s)
    s = "".join(c for c in s if not unicodedata.combining(c))
    return re.sub(r"[^a-z0-9]", "", s.lower())


# ---------- Reading PDFs (in worker processes) ----------

def page_one_text(path: str) -> str:
    try:
        from pypdf import PdfReader

        reader = PdfReader(path, strict=False)
        return reader.pages[0].extract_text() or "" if reader.pages else ""
    except Exception:
        return ""


# ---------- Planning ----------

@dataclass
class Article:
    citekey: str
    title: str
    venue: str | None
    year: int | None


@dataclass
class Entry:
    path: Path  # relative to root
    article: Article | None = None
    matched_by: str = ""
    kind: str = "unknown"
    detail: str = ""
    target: Path | None = None
    action: str = ""  # keep | move | duplicate | unmatched | conflict


ARXIV_LINK = re.compile(r"arxiv\.org/(?:abs|pdf)/(\d{4}\.\d{4,5})")
ARXIV_NAME = re.compile(r"^(\d{4}\.\d{4,5})(v\d+)?$")


def load_articles(db: sqlite3.Connection):
    by_name: dict[str, Article] = {}
    by_title: dict[str, Article] = {}
    by_arxiv: dict[str, Article] = {}
    rows = db.execute(
        "SELECT a.citekey, a.title, a.venue, a.year, f.name, a.link, a.PDF_link FROM articles a "
        "LEFT JOIN filenames f ON f.citekey = a.citekey AND f.title = a.title"
    ).fetchall()
    for citekey, title, venue, year, fname, link, pdf_link in rows:
        a = Article(citekey, title, venue, year)
        for url in (link, pdf_link):
            m = ARXIV_LINK.search(url or "")
            if m:
                by_arxiv.setdefault(m.group(1), a)
        by_name.setdefault(citekey.lower(), a)
        if fname:
            by_name.setdefault(fname.lower(), a)
        t = norm(title or "")
        if len(t) >= 20:
            by_title.setdefault(t, a)
    return by_name, by_title, by_arxiv


def find_by_title(text: str, by_title: dict[str, Article]) -> Article | None:
    head = norm(text[:1500])
    best = None
    for t, a in by_title.items():
        if t in head and (best is None or len(t) > len(norm(best.title))):
            best = a
    return best


def scan(root: Path) -> list[Path]:
    found = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS and not d.startswith(".")]
        for f in filenames:
            if f.lower().endswith(".pdf") and not f.startswith("."):
                found.append(Path(dirpath, f).relative_to(root))
    return sorted(found)


def plan(root: Path, db: sqlite3.Connection, workers: int) -> list[Entry]:
    by_name, by_title, by_arxiv = load_articles(db)
    files = scan(root)
    print(f"{len(files):,} PDFs found under {root}", file=sys.stderr)
    entries = [Entry(p) for p in files]
    for e in entries:
        a = by_name.get(e.path.stem.lower())
        if a:
            e.article, e.matched_by = a, "file name"
            continue
        m = ARXIV_NAME.match(e.path.stem)
        if m and m.group(1) in by_arxiv:
            e.article, e.matched_by = by_arxiv[m.group(1)], "arXiv id in file name"

    for e in entries:
        if from_venue_folder(e.path):
            e.kind, e.detail = "official", f"from the {e.path.parts[0]} crawl"

    # Read page 1 only where it helps: strays (to suggest a source) and unmatched files (to find the paper).
    todo = [e for e in entries if e.article is None or e.kind != "official"]
    print(f"Reading page 1 of {len(todo):,} PDFs with {workers} workers…", file=sys.stderr)
    with ProcessPoolExecutor(max_workers=workers) as pool:
        texts = pool.map(page_one_text, [str(root / e.path) for e in todo], chunksize=16)
        for n, (e, text) in enumerate(zip(todo, texts), 1):
            if e.kind != "official":
                # Strays always need a human check; page 1 only gives a suggestion.
                guess, detail = classify(text)
                e.kind = "tocheck"
                e.detail = f"looks like: {guess}" + (f" ({detail})" if detail else "")
            if e.article is None and text:
                stamp = ARXIV.search(re.sub(r"\s+", " ", text))
                a = by_arxiv.get(stamp.group(1)) if stamp else None
                if a:
                    e.article, e.matched_by = a, "arXiv id on page 1"
                else:
                    a = find_by_title(text, by_title)
                    if a:
                        e.article, e.matched_by = a, "title on page 1"
            if n % 1000 == 0:
                print(f"  {n:,} / {len(todo):,}", file=sys.stderr)

    # Targets, and one primary PDF per paper (best source, then already in place).
    by_key: dict[str, list[Entry]] = {}
    for e in entries:
        if e.article is None:
            e.action = "unmatched"
            continue
        e.target = Path(folder_for(e.article.venue, e.article.year)) / f"{e.article.citekey}.pdf"
        by_key.setdefault(e.article.citekey, []).append(e)
    for group in by_key.values():
        group.sort(key=lambda e: (KIND_RANK[e.kind], e.path != e.target, str(e.path)))
        primary, *others = group
        primary.action = "keep" if primary.path == primary.target else "move"
        for o in others:
            # Keep extra copies next to the primary, named <citekey>.<source>[.n].pdf
            o.action = "duplicate"
            o.target = primary.target.with_name(f"{primary.article.citekey}.{o.kind}.pdf")
    # Avoid two duplicates landing on the same name.
    taken: set[Path] = {e.target for e in entries if e.action in ("keep", "move")}
    for e in entries:
        if e.action == "duplicate":
            base, n = e.target, 2
            while e.target in taken and e.target != e.path:
                e.target = base.with_name(f"{base.stem}.{n}.pdf")
                n += 1
            taken.add(e.target)
            if e.target == e.path:
                e.action = "keep-duplicate"
    return entries


# ---------- Applying ----------

def ensure_schema(db: sqlite3.Connection) -> None:
    db.execute(
        "CREATE TABLE IF NOT EXISTS pdf_files(citekey TEXT, title TEXT, path TEXT, added TEXT, "
        "source TEXT, source_detail TEXT, PRIMARY KEY(citekey, title))"
    )
    cols = {r[1] for r in db.execute("PRAGMA table_info(pdf_files)")}
    for col in ("source", "source_detail"):
        if col not in cols:
            db.execute(f"ALTER TABLE pdf_files ADD COLUMN {col} TEXT")


def apply(root: Path, db_path: Path, db: sqlite3.Connection, entries: list[Entry], prefix: str) -> None:
    backup = db_path.with_name(f"{db_path.stem}.backup-{datetime.now():%Y%m%d-%H%M%S}{db_path.suffix}")
    shutil.copy2(db_path, backup)
    print(f"Database backed up to {backup}", file=sys.stderr)

    moved = conflicts = 0
    for e in entries:
        if e.action in ("move", "duplicate"):
            src, dst = root / e.path, root / e.target
            if dst.exists():
                e.action = "conflict"
                conflicts += 1
                continue
            dst.parent.mkdir(parents=True, exist_ok=True)
            os.rename(src, dst)
            moved += 1

    ensure_schema(db)
    today = datetime.now().strftime("%Y-%m-%d")
    rows = [
        (e.article.citekey, e.article.title, f"{prefix}/{e.target.as_posix()}" if prefix else e.target.as_posix(), today, e.kind, e.detail)
        for e in entries
        if e.action in ("keep", "move")
    ]
    db.executemany(
        "INSERT OR REPLACE INTO pdf_files (citekey, title, path, added, source, source_detail) VALUES (?, ?, ?, ?, ?, ?)",
        rows,
    )
    db.commit()

    # Remove folders left empty by the moves.
    for dirpath, _, _ in sorted(os.walk(root), key=lambda w: -len(w[0])):
        p = Path(dirpath)
        if p != root and not any(p.iterdir()):
            p.rmdir()
    print(f"Moved {moved:,} files ({conflicts} skipped: target already exists). Recorded {len(rows):,} PDFs in the database.", file=sys.stderr)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--root", required=True, type=Path, help="folder holding the venue folders (e.g. References-Scratch)")
    ap.add_argument("--db", required=True, type=Path, help="overview.sqlite")
    ap.add_argument("--apply", action="store_true", help="move the files and write the database (default: only show the plan)")
    ap.add_argument("--report", type=Path, default=Path("organise-report.csv"), help="CSV report of the plan")
    ap.add_argument("--prefix", default="PDFs", help='folder inside the OneDrive app folder where --root is uploaded (default "PDFs")')
    ap.add_argument("--workers", type=int, default=os.cpu_count() or 4)
    args = ap.parse_args()

    root = args.root.expanduser().resolve()
    db_path = args.db.expanduser().resolve()
    db = sqlite3.connect(db_path)
    entries = plan(root, db, args.workers)

    with open(args.report, "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["action", "file", "target", "citekey", "matched_by", "source", "source_detail"])
        for e in entries:
            w.writerow([e.action, e.path.as_posix(), e.target.as_posix() if e.target else "",
                        e.article.citekey if e.article else "", e.matched_by, e.kind, e.detail])

    count = lambda a: sum(e.action == a for e in entries)
    kinds = {k: sum(e.kind == k for e in entries if e.action in ("keep", "move")) for k in KIND_RANK}
    print(
        f"\nPlan: {count('keep'):,} already in place, {count('move'):,} to move, "
        f"{count('duplicate') + count('keep-duplicate'):,} extra copies of a paper, {count('unmatched'):,} not in the database.\n"
        f"Sources: {kinds['official']:,} official (venue folders), {kinds['tocheck']:,} to check (Others, _Scratch…).\n"
        f"Report: {args.report.resolve()}",
        file=sys.stderr,
    )
    for e in [e for e in entries if e.action == "move"][:15]:
        print(f"  move {e.path} -> {e.target}", file=sys.stderr)

    if args.apply:
        apply(root, db_path, db, entries, args.prefix.strip("/"))
    else:
        print("\nNothing changed. Run again with --apply to do it.", file=sys.stderr)


if __name__ == "__main__":
    main()
