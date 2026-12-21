# Reference Library

A browser app for a literature-review reference database (SQLite) stored on OneDrive.
It runs entirely in the browser: no server, no subscription. Sign-in and file access
go straight from your browser to Microsoft; the app's host only serves static files.

## How it works

- **Sign-in:** Microsoft (MSAL, auth code + PKCE), work/school or personal accounts.
- **Storage:** the database is read and written in OneDrive through Microsoft Graph.
- **Database:** SQLite runs in the browser (sql.js / WebAssembly).
- **Offline cache:** the last copy is cached in IndexedDB with its eTag, so reopening
  doesn't re-download it. Unsaved changes are stored locally too.
- **Safe saves:** uploads use `If-Match`. If another device saved in the meantime,
  the app downloads that version, re-applies your changes on top, and saves again.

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
