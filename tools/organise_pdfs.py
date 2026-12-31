#!/usr/bin/env python3
"""Organise a local folder of PDFs for the Reference Library app, before uploading it.

First it gives papers that share a citekey one each (see unique_citekeys.py).
Then, for every PDF under --root, it:
  1. finds the paper in the database (file name = citekey or crawler file name,
     otherwise the title printed on page 1),
  2. works out where it should live: <VENUE>-<YEAR>/<letter>/<citekey>.pdf, with the
     venue recorded in the database (never the PDF's address) and the first letter
     of the citekey, e.g. CVPR-2024/W/Wu2024OpenVocabularyVA.pdf. PDFs in Others get
     the folder of their own venue too,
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
and the database to "Apps/Reference Library/", named database.sqlite.
"""

from __future__ import annotations

import argparse
import csv
import json
import logging
import os
import re
import sqlite3
import sys
import unicodedata
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

import unique_citekeys

SHARED = Path(__file__).resolve().parent.parent / "shared"
SKIP_DIRS = {"_Backups", "_BibTeX"}
KIND_RANK = {"official": 0, "arxiv": 1, "submission": 2, "unknown": 3, "tocheck": 4}
NOT_VENUE_FOLDERS = {"others", "other", "other-unknown"}
# Extra copies of a paper: <citekey>.<source>[.n].pdf
EXTRA = re.compile(r"^(.+)\.(official|arxiv|submission|unknown|tocheck)(\.\d+)?$")
# Files macOS and Windows leave in folders; they don't make a folder worth keeping.
JUNK = {".DS_Store", "Thumbs.db", "desktop.ini"}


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


# Names changed or added in the app (Tools > Venues): any name in lower case -> the short name now.
KNOWN_VENUES: dict[str, str] = {}


def ensure_venues(db: sqlite3.Connection) -> None:
    """Same tables and first long names as ensureSchema() in src/db.ts."""
    db.execute("CREATE TABLE IF NOT EXISTS venues(short TEXT PRIMARY KEY, name TEXT)")
    db.execute("CREATE TABLE IF NOT EXISTS venue_aliases(alias TEXT PRIMARY KEY, short TEXT)")
    db.execute(
        "CREATE TABLE IF NOT EXISTS venue_dates(venue TEXT, year INTEGER, abstract TEXT, paper TEXT, "
        "start TEXT, end TEXT, place TEXT, link TEXT, PRIMARY KEY(venue, year))"
    )
    for short, name in json.loads((SHARED / "venues.json").read_text(encoding="utf-8"))["names"].items():
        db.execute(
            "INSERT OR IGNORE INTO venues SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM venue_aliases WHERE alias = ?)",
            (short, name, short.lower()),
        )


def set_venue(db: sqlite3.Connection, c: dict) -> None:
    """Same as setVenue() in src/db.ts."""
    short, was = c["short"], c.get("was")
    db.execute("DELETE FROM venue_aliases WHERE alias = ?", (short.lower(),))
    if was and was != short:
        db.execute("UPDATE venue_aliases SET short = ? WHERE short = ?", (short, was))
        db.execute("INSERT OR REPLACE INTO venue_aliases (alias, short) VALUES (?, ?)", (was.lower(), short))
        db.execute("DELETE FROM venues WHERE short = ?", (was,))
        db.execute("UPDATE OR REPLACE venue_dates SET venue = ? WHERE venue = ?", (short, was))
    db.execute("INSERT OR REPLACE INTO venues (short, name) VALUES (?, ?)", (short, c["name"]))


def load_venues(db: sqlite3.Connection) -> None:
    """Same as syncVenues() in src/db.ts."""
    venues = db.execute("SELECT short, name FROM venues").fetchall()
    KNOWN_VENUES.clear()
    KNOWN_VENUES.update({name.lower(): short for short, name in venues if name})
    KNOWN_VENUES.update(db.execute("SELECT alias, short FROM venue_aliases").fetchall())
    KNOWN_VENUES.update({short.lower(): short for short, _ in venues})


def short_venue(venue: str | None) -> str:
    v = (venue or "").strip()
    if not v:
        return ""
    if v.lower() in KNOWN_VENUES:
        return KNOWN_VENUES[v.lower()]
    short = next((name for rx, name in VENUE_RULES if rx.search(v)), v)
    return KNOWN_VENUES.get(short.lower(), short)


def is_acronym(v: str) -> bool:
    return bool(re.fullmatch(r"[^\s./\\]+", v))


def acronym(venue: str | None) -> str:
    """The venue's short name, or a guess when no rule gives one. Same as acronym() in src/venues.ts."""
    v = short_venue(venue)
    if not v or is_acronym(v):
        return v
    given = re.search(r"\(([A-Z][A-Za-z&-]*[A-Z])(?:[ '’]*\d{2,4})?\)", v)
    if given:
        return given.group(1)
    skip = {"of", "the", "and", "on", "in", "for", "a", "an", "to", "with", "ieee", "acm", "cvf", "proceedings", "proc"}
    words = [w for w in re.split(r"[\W_]+", re.sub(r"\([^)]*\)", " ", v)) if w[:1].isalpha() and w.lower() not in skip]
    if len(words) > 1:
        return "".join(w[0].upper() for w in words)
    return words[0] if words else re.sub(r"[\W_]+", "-", v)


def folder_for(citekey: str, venue: str | None, year: int | None) -> str:
    """Same as pdfFolderFor() in src/lookup.ts, without the PDFs/ prefix."""
    v = re.sub(r'[\\/:*?"<>|#%\s]+', "-", acronym(venue))
    letter = citekey[0].upper() if re.match(r"[A-Za-z]", citekey) else "0-9"
    top = f"{v}-{year or 'unknown'}" if v else "Others"
    return f"{top}/{letter}"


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

# pypdf reports every oddity it finds in a PDF.
logging.getLogger("pypdf").setLevel(logging.CRITICAL)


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
    name: str = ""  # the crawler's file name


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
    by_name: dict[str, list[Article]] = {}
    by_key: dict[str, Article] = {}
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
        by_key.setdefault(citekey.lower(), a)
        if fname:
            a.name = fname
            by_name.setdefault(fname.lower(), []).append(a)
        t = norm(title or "")
        if len(t) >= 20:
            by_title.setdefault(t, a)
    return by_name, by_key, by_title, by_arxiv


def find_by_name(rel: Path, by_name: dict[str, list[Article]], by_key: dict[str, Article]) -> Article | None:
    """The crawler's own file names come first: they are unique except for upper/lower case."""
    named = by_name.get(rel.stem.lower(), [])
    if len(named) > 1:
        top = rel.parts[0].lower()
        named = sorted(named, key=lambda a: (f"{acronym(a.venue)}-{a.year}".lower() != top, a.name != rel.stem))
    return named[0] if named else by_key.get(rel.stem.lower())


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
        if Path(dirpath) == root and "Reviews" in dirnames:
            dirnames.remove("Reviews")  # papers to review, kept by the app
        if Path(dirpath).name == "_Scratch":
            dirnames[:] = []  # topics made in the app: their PDFs stay there until added
        for f in filenames:
            if f.lower().endswith(".pdf") and not f.startswith("."):
                found.append(Path(dirpath, f).relative_to(root))
    return sorted(found)


def recorded_sources(db: sqlite3.Connection, prefix: str) -> dict[str, tuple[str, str]]:
    """Path under --root -> source, for the PDFs an earlier run or the app recorded."""
    if not {"source", "source_detail"} <= {r[1] for r in db.execute("PRAGMA table_info(pdf_files)")}:
        return {}
    start = f"{prefix}/" if prefix else ""
    rows = db.execute("SELECT path, source, source_detail FROM pdf_files WHERE source IS NOT NULL AND path IS NOT NULL")
    return {p[len(start):]: (s, d or "") for p, s, d in rows if p.startswith(start)}


def plan(root: Path, db: sqlite3.Connection, workers: int, prefix: str) -> list[Entry]:
    by_name, by_key, by_title, by_arxiv = load_articles(db)
    recorded = recorded_sources(db, prefix)
    shared = {old.lower() for old, _ in unique_citekeys.renamed(db)}
    files = scan(root)
    print(f"{len(files):,} PDFs found under {root}", file=sys.stderr)
    entries = [Entry(p) for p in files]
    for e in entries:
        a = find_by_name(e.path, by_name, by_key)
        extra = EXTRA.match(e.path.stem)
        if not a and extra:
            e.kind = extra.group(2)
            # Copies of a paper that shared its citekey may be the other paper: page 1 tells.
            if extra.group(1).lower() not in shared:
                a = by_key.get(extra.group(1).lower())
        if a:
            e.article, e.matched_by = a, "file name"
            continue
        m = ARXIV_NAME.match(e.path.stem)
        if m and m.group(1) in by_arxiv:
            e.article, e.matched_by = by_arxiv[m.group(1)], "arXiv id in file name"

    for e in entries:
        if e.path.as_posix() in recorded:
            e.kind, e.detail = recorded[e.path.as_posix()]
        elif EXTRA.match(e.path.stem):
            pass  # its name says what it is
        elif from_venue_folder(e.path):
            e.kind, e.detail = "official", f"from the {e.path.parts[0]} crawl"

    # Read page 1 only where it helps: strays (to suggest a source) and unmatched files (to find the paper).
    settled = lambda e: e.kind == "official" or e.path.as_posix() in recorded or EXTRA.match(e.path.stem)
    todo = [e for e in entries if e.article is None or not settled(e)]
    print(f"Reading page 1 of {len(todo):,} PDFs with {workers} workers…", file=sys.stderr)
    with ProcessPoolExecutor(max_workers=workers) as pool:
        texts = pool.map(page_one_text, [str(root / e.path) for e in todo], chunksize=16)
        for n, (e, text) in enumerate(zip(todo, texts), 1):
            if not settled(e):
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
            extra = EXTRA.match(e.path.stem)
            if e.article is None and extra:
                e.article, e.matched_by = by_key.get(extra.group(1).lower()), "file name"
            if n % 1000 == 0:
                print(f"  {n:,} / {len(todo):,}", file=sys.stderr)

    # Targets, and one primary PDF per paper (best source, then already in place).
    copies: dict[str, list[Entry]] = {}
    for e in entries:
        if e.article is None:
            e.action = "unmatched"
            continue
        e.target = Path(folder_for(e.article.citekey, e.article.venue, e.article.year)) / f"{e.article.citekey}.pdf"
        copies.setdefault(e.article.citekey, []).append(e)
    for group in copies.values():
        # Of two equals, the one in the venue folder itself comes before one in a subfolder (e.g. Supplementary).
        group.sort(key=lambda e: (KIND_RANK.get(e.kind, 9), e.path != e.target, len(e.path.parts), str(e.path)))
        # Which of two copies opens may have been chosen in the app: keep that choice.
        chosen = [e for e in group if e.path.as_posix() in recorded and not EXTRA.match(e.path.stem)]
        if len(chosen) == 1 and all(EXTRA.match(e.path.stem) for e in group if e is not chosen[0]):
            group.sort(key=lambda e: e is not chosen[0])
        primary, *others = group
        primary.action = "keep" if primary.path == primary.target else "move"
        for o in others:
            # Keep extra copies next to the primary, named <citekey>.<source>[.n].pdf
            o.action = "duplicate"
            o.target = primary.target.with_name(f"{primary.article.citekey}.{o.kind}.pdf")
    # Avoid two duplicates landing on the same name.
    taken: set[Path] = {e.target for e in entries if e.action in ("keep", "move")}
    # An extra copy that is already well named keeps its name.
    for e in entries:
        m = EXTRA.match(e.path.stem) if e.action == "duplicate" else None
        if m and e.path.parent == e.target.parent and m.group(1) == e.article.citekey and m.group(2) == e.kind:
            e.target, e.action = e.path, "keep-duplicate"
            taken.add(e.path)
    for e in entries:
        if e.action == "duplicate":
            base, n = e.target, 2
            while e.target in taken and e.target != e.path:
                e.target = base.with_name(f"{base.stem}.{n}.pdf")
                n += 1
            taken.add(e.target)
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


def move_all(root: Path, moves: list[Entry]) -> int:
    """Move the files, or none of them if something fails. A target may be another file's present place."""
    done: list[tuple[Path, Path]] = []

    def rename(src: Path, dst: Path) -> None:
        dst.parent.mkdir(parents=True, exist_ok=True)
        os.rename(src, dst)
        done.append((src, dst))

    try:
        # Files standing where another one has to go step aside first.
        targets = {str(e.target).lower() for e in moves}
        src = {id(e): root / e.path for e in moves}
        for e in moves:
            if str(e.path).lower() in targets:
                aside = src[id(e)].with_name(e.path.name + ".moving")
                rename(src[id(e)], aside)
                src[id(e)] = aside
        conflicts = 0
        for e in moves:
            if (root / e.target).exists():
                e.action = "conflict"
                conflicts += 1
                if src[id(e)] != root / e.path:
                    rename(src[id(e)], root / e.path)
                continue
            rename(src[id(e)], root / e.target)
        return conflicts
    except BaseException:
        print("Stopped: putting the files back…", file=sys.stderr)
        for a, b in reversed(done):
            os.rename(b, a)
        raise


def apply(root: Path, db_path: Path, db: sqlite3.Connection, renames: list, entries: list[Entry], prefix: str) -> None:
    print(f"Database backed up to {unique_citekeys.backup(db_path)}", file=sys.stderr)

    # Nothing is written to the database unless the files could be moved.
    ensure_schema(db)
    unique_citekeys.apply(db, renames)

    moves = [e for e in entries if e.action in ("move", "duplicate")]
    conflicts = move_all(root, moves)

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
    # A crawled file name that is now another paper's citekey would match the wrong PDF from here on.
    db.execute(
        "UPDATE filenames SET name = citekey WHERE lower(name) != lower(citekey) "
        "AND lower(name) IN (SELECT lower(citekey) FROM articles)"
    )
    db.commit()

    # Remove folders left empty by the moves.
    for dirpath, _, _ in sorted(os.walk(root), key=lambda w: -len(w[0])):
        p = Path(dirpath)
        left = list(p.iterdir())
        if p != root and p.parent.name != "_Scratch" and all(f.name in JUNK for f in left):
            for f in left:
                f.unlink()
            p.rmdir()
    print(
        f"Moved {len(moves) - conflicts:,} files ({conflicts} skipped: target already exists). "
        f"Recorded {len(rows):,} PDFs in the database.",
        file=sys.stderr,
    )


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--root", required=True, type=Path, help="folder holding the venue folders (e.g. References-Scratch)")
    ap.add_argument("--db", required=True, type=Path, help="overview.sqlite")
    ap.add_argument("--apply", action="store_true", help="move the files and write the database (default: only show the plan)")
    ap.add_argument("--report", type=Path, default=Path("organise-report.csv"), help="CSV report of the plan")
    ap.add_argument("--prefix", default="PDFs", help='folder inside the OneDrive app folder where --root is uploaded (default "PDFs")')
    ap.add_argument("--changes", type=Path, help="database.changes.json from OneDrive, to know which papers you have used in the app (only read)")
    ap.add_argument("--workers", type=int, default=os.cpu_count() or 4)
    args = ap.parse_args()

    root = args.root.expanduser().resolve()
    db_path = args.db.expanduser().resolve()
    if not db_path.is_file():
        sys.exit(f"No database at {db_path}")
    db = sqlite3.connect(db_path)
    prefix = args.prefix.strip("/")
    # Plan on a copy in memory, with the new citekeys already in it.
    preview = sqlite3.connect(":memory:")
    db.backup(preview)
    changes = unique_citekeys.load_changes(args.changes)
    # Venues and corrected details from the app, so that PDFs go where the app would put them.
    ensure_venues(preview)
    renamed = unique_citekeys.renamed(preview)
    for c in changes:
        if c["kind"] == "venue":
            set_venue(preview, c)
        elif c["kind"] == "details":
            key = renamed.get((c["citekey"], c["title"]), c["citekey"])
            preview.execute(
                "UPDATE articles SET venue = ?, year = ? WHERE citekey = ? AND title = ?",
                (c["venue"] or None, c["year"] or None, key, c["title"]),
            )
    load_venues(preview)
    renames = unique_citekeys.plan(preview, changes)
    unique_citekeys.apply(preview, renames)
    if renames:
        print(f"{len(renames)} papers share a citekey with another one and get a new one:\n{unique_citekeys.describe(renames)}\n", file=sys.stderr)
    entries = plan(root, preview, args.workers, prefix)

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

    guessed: dict[str, tuple[str, int]] = {}
    for e in entries:
        if e.article and not is_acronym(short_venue(e.article.venue)) and short_venue(e.article.venue):
            v = short_venue(e.article.venue)
            guessed[v] = (acronym(v), guessed.get(v, ("", 0))[1] + 1)
    if guessed:
        print("\nNo acronym known for these venues. To change a guess, set its short name in the app (Tools > Venues) and pass --changes:", file=sys.stderr)
        for v, (short, n) in sorted(guessed.items()):
            print(f"  {v} -> {short} ({n} PDF{'s' if n > 1 else ''})", file=sys.stderr)

    if args.apply:
        apply(root, db_path, db, renames, entries, prefix)
    else:
        print("\nNothing changed. Run again with --apply to do it.", file=sys.stderr)


if __name__ == "__main__":
    main()
