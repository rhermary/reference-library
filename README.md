# Reference Library

A browser app for a literature-review reference database (SQLite) stored on OneDrive.
It runs entirely in the browser: no server, no subscription. Sign-in and file access
go straight from your browser to Microsoft; the app's host only serves static files.

## How it works

- **Sign-in:** Microsoft (MSAL, auth code + PKCE), work/school or personal accounts.
- **Storage:** files are read and written in OneDrive through Microsoft Graph.
- **Database:** SQLite runs in the browser (sql.js / WebAssembly). The app only reads
  `database.sqlite`. It is cached in the browser and downloaded again only when you replace it.
- **Your changes:** statuses, tags, projects, highlights, PDF records and added papers are saved in
  `database.changes.json`, next to the database, and applied on top of it when the app opens.
  Unsaved changes are stored locally too.
- **Safe saves:** uploads use `If-Match`. If another device saved in the meantime,
  the app downloads its changes, adds yours on top, and saves again.

## Notes, citations and mind maps

- Each paper has a note, `Notes/<citekey>.md`. Click a paper, in the library or on a map, to open it.
- Type `@` and a citekey in a note or a map card to cite a paper. It is stored as an Obsidian link,
  `[[Kim2023ContrastiveTA|Kim et al., 2023]]`, and shown as a clickable [Kim et al., 2023].
- **+ List** on a map adds a card listing papers: either those matching a filter (project, status, tag, venue, year),
  which follows the library, or papers you choose. Obsidian shows it as a text card with links. For a filter,
  that text is the list as it was when the map was last saved.
- Mind maps are Obsidian canvases in `Maps/<project>/<name>.canvas`. Maps directly in `Maps/` belong to no project.

## Adding papers from PDFs

Drop PDFs anywhere in the app, or press **+ Add paper > Choose PDFs**. They are stored in `PDFs/_Scratch` first, so you can
deal with them later; **PDFs to add** in the header lists what is waiting, including files you put in that folder yourself.
The app reads each first page (title, arXiv id, DOI), looks in your library, then online. Then, with one click:

- **New paper:** it is added, and the PDF moves to `PDFs/<VENUE>-<YEAR>/<citekey>.pdf`.
- **Already in the library, without a PDF:** the PDF is attached to it.
- **Already there, with another PDF:** keep both (you choose which one opens; the other stays next to it as
  `<citekey>.<source>.pdf`) or delete the new one. An exact copy is pointed out.
- **Not sure:** you pick the paper from the suggestions, your library, or an online search.

## Working in a local folder

In Chrome or Edge on a computer, **Open a folder** (on the start page, or in Settings) works on a copy
of the app folder without OneDrive or a sign-in. The folder is laid out like the one in OneDrive:

```
database.sqlite   database.changes.json   PDFs/   Notes/   Maps/
```

Everything is saved in that folder and nowhere else. It is not synced with OneDrive: copy
`database.changes.json`, `Notes/` and `Maps/` back yourself if you want the changes there.
Brave needs `brave://flags/#file-system-access-api` turned on. Safari and Firefox don't let web apps write to a folder.

After the first visit the app itself also opens without internet, so a local folder works fully offline.

## Setup

1. Register an app in Microsoft Entra (App registrations > New registration):
   - Supported accounts: *any organizational directory and personal Microsoft accounts*
   - Redirect URI, platform *Single-page application*: `http://localhost:5173/` and
     `https://<user>.github.io/<repo>/`
2. Copy `.env.example` to `.env.local` and set `VITE_MS_CLIENT_ID`, or paste the ID
   in the app's Settings.
3. `npm install && npm run dev`

## Deploy

Push to `main`. The GitHub Actions workflow builds and publishes to GitHub Pages.
The client ID is set in the workflow (it is public); a repository variable `MS_CLIENT_ID`
overrides it. Set Pages to deploy from *GitHub Actions*.

## Organising a local PDF folder before upload

`tools/organise_pdfs.py` files every PDF as `<VENUE>-<YEAR>/<citekey>.pdf` and records it in
the database. PDFs in a crawled venue folder (CVPR-2024, VLDB-v17, …) are labelled official;
the others (Others, _Scratch, …) are labelled "to check", with a suggestion read from page 1,
and confirmed in the app (Edit > My PDF is). It only shows the plan unless you pass `--apply`.

```
pip install pypdf
python3 tools/organise_pdfs.py --root ~/References-Scratch --db ~/References-Scratch/overview.sqlite
python3 tools/organise_pdfs.py --root ~/References-Scratch --db ~/References-Scratch/overview.sqlite --apply
```

Extra copies of a paper are kept next to the main one as `<citekey>.<source>.pdf`.
Venue names and source rules are in `shared/`, used by both the script and the app.

## Getting your changes into the database file

Python tools that read `database.sqlite` directly don't see changes made in the app. Merge them in with:

```
python3 tools/merge_changes.py --db database.sqlite --changes database.changes.json
python3 tools/merge_changes.py --db database.sqlite --changes database.changes.json --gzip
```

The database is backed up first. `--gzip` also writes `database.sqlite.gz`, about a third of the size.
Upload either one: the app opens the newer of the two. Leave `database.changes.json` on OneDrive;
applying it again changes nothing. (**Tools > Download a copy of the database** also gives a merged file.)
