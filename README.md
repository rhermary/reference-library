# Reference Library

A browser app for a literature-review reference database (SQLite) stored on OneDrive.
It runs entirely in the browser: no server, no subscription. Sign-in and file access
go straight from your browser to Microsoft; the app's host only serves static files.

[![Preview of the demo: reading a paper with notes beside it, then a mind map](docs/demo-preview.gif)](https://rhermary.github.io/reference-library/demo/reference-library-demo.mp4)

**[Watch the full demo](https://rhermary.github.io/reference-library/demo/reference-library-demo.mp4)** (2 min 19, no sound, with captions).
The papers and reviews in it are invented.

## How it works

- **Sign-in:** Microsoft (MSAL, auth code + PKCE), work/school or personal accounts.
- **Storage:** files are read and written in OneDrive through Microsoft Graph.
- **Database:** SQLite runs in the browser (sql.js / WebAssembly). The app only reads
  `database.sqlite`. It is cached in the browser and downloaded again only when you replace it.
- **Your changes:** statuses, tags, projects, highlights, PDF records, papers to review and added papers are saved in
  `database.changes.json`, next to the database, and applied on top of it when the app opens.
  Unsaved changes are stored locally too.
- **Fast start:** when the database and your changes are on the device already, the library opens from them at once,
  also without internet. OneDrive is asked meanwhile whether another device changed something or the database was replaced.
- **Safe saves:** uploads use `If-Match`. If another device saved in the meantime,
  the app downloads its changes, adds yours on top, and saves again.

## Today

The app opens on **Today**:

- **Continue reading:** the paper you read last, at the page you stopped at. Any PDF you open again starts at that page, on every device.
  A PDF only opened for a moment doesn't count. **Mark as read** takes the paper off.
- **Read next:** the papers with the status *To Read*. **Change the order** moves them; the ones you haven't ordered follow, newest first.
  **Edit > Read this next** on a paper in the library puts it at the top.
- **Daily suggestions**, under Read next, when there is a daily list (see Suggestions): the papers you haven't decided on, the last day first. **Add** puts one in the library and in Read next, `✕` dismisses it, and its title shows why it was picked.
- **Coming up:** your reviews, and the next deadlines of the 20 venues you have the most papers from or whose dates you entered.
- **Today's note:** a preview. Click it to write in the Dailies tab.
  `@` cites a paper, and tasks (`- [ ]`) can be ticked in the preview. Search doesn't look in these notes yet.

The page you stopped at and the order are saved in `database.changes.json` (tables `reading` and `read_next`).

## Dailies and Notes

The two tabs read Obsidian folders as they are. Copy them into the app's folder:

- **Dailies:** `Dailies/2024/09_Sep/24-09-18.md` (a folder copied as `dailies` works too). New days follow the same layout. Notes made earlier in `Daily/YYYY-MM-DD.md` are moved there. If a day has a note in both places, the old one stays where it is and is listed apart.
  The search takes words, dates or both: `sept 2024`, `24-09`, `18/09/2024`, `monday gan`. A full date opens that day even if nothing is written yet. The calendar button shows a month. Click its title for the whole year, and again for all the years, with the number of notes in each. `‹` `›` next to the note go to the previous and next day with a note.
  **Open in a tab** (or `⌘` / `Ctrl` + click on one found) gives a day its own tab, so that several can be open at once.
- **Notes:** any folders inside `Notes/`, such as `Notes/2025/Report Metric.md`. Notes on papers are not there but in `Papers/`.
- **Images and files:** paste or drop them in a note, or press **Attach**. They go in an `attachments` folder next to the note, and are written as in Obsidian, `![[Pasted image 20250606155512.png]]`.
- **Drawings:** press **Draw** in a note, or **+ Drawing** in the Notes tab, for a drawing made with Excalidraw. Click a drawing in a note to change it.
  They are `.excalidraw.md` files, the format of Obsidian's Excalidraw plugin, and existing ones open too. Chinese and Japanese in drawings use a font that is downloaded from Excalidraw's own server.
- **Maths:** `$…$` in a line and `$$…$$` on their own are shown as formulas in the preview, and on the cards of maps.
- **Links:** type `[[` to link a note. Notes that link to the open one are listed under it, and renaming a note updates the links to it.

## Tabs

Papers, maps and notes open in tabs at the top of the window, in two groups: on the left the page chosen in the sidebar and the maps, on the right the papers and notes.

- Going back to a tab shows it as you left it: the page and zoom of a PDF, the place on a map, the note next to it. Changes are saved when you leave.
- Notes open in a preview tab, with the title in italics: the next note you open takes its place. Click the tab or change the note, and the tab stays.
- Papers and maps always get their own tab. Opening something that has a tab goes to it. **Read, open next** closes the paper you have just read.
- `✕` or the middle mouse button closes a tab. `Esc` leaves a paper without closing it. `☰` shows the sidebar over a paper.
- When there isn't room for all, the ones used last stay in the bar. The arrow at the end lists every open tab, and can close all papers and notes at once.
- The tabs are remembered on each device. The app still starts on Today.

## Search everything

The search at the top of the sidebar (`⌘K`, or `Ctrl+K` on Windows) looks for papers by title, author, venue, year, tag or citekey, and for text in highlights, notes, dailies, drawings, maps, reviews and the names of the PDFs in Scratch.
A result must have all the words. The arrows go through the results and `Enter` opens one: a highlight opens the PDF at its page. The text inside PDFs isn't searched.

## Fast screening

**Screen**, next to the library's filters, goes through the papers of the current search one by one: those "Not Read", or those with the status chosen in the filters.
It shows page 1 of the PDF, and one button per status, which moves on to the next paper.

- **Keys:** `1` to `6` choose a status, the arrows (or `j` and `k`) move without choosing, `Z` undoes, `Esc` closes.
- **Papers without a PDF:** the abstract is looked up on OpenAlex by the paper's title, so that title is sent there. Abstracts found are kept on the device.

## Notes, citations and mind maps

- Each paper has a note, `Papers/<citekey>.md`. Those made earlier in `Notes/` are moved there, and the cards of the maps follow. Click a paper, in the library or on a map, to open it.
- Type `@` and a citekey in a note or a map card to cite a paper. It is stored as an Obsidian link,
  `[[Kim2023ContrastiveTA|Kim et al., 2023]]`, and shown as a clickable [Kim et al., 2023].
- **+ List** on a map adds a card listing papers: either those matching a filter (project, status, tag, venue, year),
  which follows the library, or papers you choose. Obsidian shows it as a text card with links. For a filter,
  that text is the list as it was when the map was last saved.
- The bin at the top of a map deletes it. Its papers and their notes stay.
- A project opens on a page with its notes, maps and papers. Its notes are the files in `Notes/<project>/`, in subfolders too:
  press **+ Note** there, or **Rename** a note to `<project>/<name>` to move it in. The library can also be filtered by project.
- A map has the papers of its project on the left (drag one onto the map, or press **+**), and the note of a paper on the right.
  On a phone the map is also an outline, which follows its links and groups. **All its papers, with filters** shows the list.
- In the reader, **Read, open next** marks the paper as read and opens the next one to read, from the project whose map is open if there is one.
  **On your maps** shows what the paper is linked to, and puts it on another map.
- Mind maps are Obsidian canvases in `Maps/<project>/<name>.canvas`. Maps directly in `Maps/` belong to no project.

## Correcting a venue

**Edit** on a paper changes its venue and year; **Find the venue** looks them up. The PDF then moves to the matching folder.
The citekey stays the same, so citations keep working. To find papers to correct, pick an odd name under Venues in the filters.

**Tools > Check PDFs** reads page 1 of every PDF in a folder and lists the ones that show another paper than their citekey's.
It changes nothing. Results are remembered on the device, so a check can be stopped and continued.

**Tools > Venues** lists every venue with its short and long name. Rename one, or merge two by giving them the same short name;
papers recorded under the old name follow. Then run Organise PDFs, since the short name names the folder.
The changes are in `database.changes.json`, and `merge_changes.py` puts them in the database's `venues` and `venue_aliases` tables.
The names to start with are in `shared/venues.json`.

## Calendar of venues

**Reviews and dates > Calendar** in the sidebar shows the submission deadlines and dates of the conferences you have papers from,
or of every conference in the list. Press a day to see what is on it. A deadline is on the day the conference announces;
the list below also gives it in your time.

The dates come from [ccf-deadlines](https://github.com/ccfddl/ccf-deadlines), kept by volunteers. The app downloads the whole list
at most twice a day and keeps it for offline use; nothing about your library is sent. **Add dates** adds what is missing and
**Correct the dates** replaces what is wrong. Yours are saved in `database.changes.json` (table `venue_dates`).

## Adding papers from PDFs

Drop PDFs anywhere in the app, or press **+ Add paper > Choose PDFs**. They are stored in `PDFs/_Scratch` first, so you can
deal with them later; **Scratch** in the sidebar lists what is waiting, including files you put directly in that folder yourself.
The app reads each first page (title, arXiv id, DOI), looks in your library, then online. Then, with one click:

- **New paper:** it is added, and the PDF moves to `PDFs/<VENUE>-<YEAR>/<citekey>.pdf`.
- **Already in the library, without a PDF:** the PDF is attached to it.
- **Already there, with another PDF:** keep both (the official one opens, or the one you choose when neither is known to be official;
  the other stays next to it as `<citekey>.<source>.pdf`) or delete the new one. An exact copy is pointed out.
- **Not sure:** you pick the paper from the suggestions, your library, or an online search.

### Notes on PDFs in Scratch

A PDF in Scratch opens in a tab with its note and highlights next to it, like a paper. The note is `Papers/_Scratch/<topic>/<name of the PDF>.md`.
It follows the PDF when you move it to another topic. If you rename or move the PDF in OneDrive, the app finds its note again the next time it reads Scratch;
in a folder on this computer it can only do so when the name of the PDF stays the same.
**Add to library** at the top finds its paper. The note and highlights then become the paper's; if the paper has a note already, yours goes below it under **Notes from Scratch**.

### Topics

The folders inside `PDFs/_Scratch` are topics: PDFs you found on a subject and may want later. The **Scratch** page
shows them as loose papers, next to the PDFs that are in none, each with a picture of its first page. **+ Folder** makes a new one. Drop PDFs on a folder to keep them there, and drag a PDF onto a folder to file it.
From the **⋯** of a PDF you can move it to another topic, delete it, or find its paper and add it. A paper that is added is tagged with
the topic, so it stays listed on the page while its PDF moves to its venue folder. Organise PDFs, in the app and the script, leaves topics alone.

### Suggestions

**Suggestions**, at the top of the Scratch page, holds papers found for you, such as a list made by Claude, that you haven't decided on.
There is a card for each question you asked, drawn as a folder, and for each daily list, drawn as a calendar page. Click it for its papers, with the reason each was picked. **Add a list** makes a new card from a `.json` file; dropping the file anywhere in the app does the same. A card goes away when nothing is left to decide in it.

- **Add to library** gives the paper its citekey and the status *To Read*, and puts it in the project chosen at the top. If the venue is unknown, or something is missing, it asks.
- **Keep for later** leaves it there. **Dismiss** takes it away, and it isn't suggested again by a later list. **Dismiss the rest** does that for all that are left. To get dismissed papers back, open the same list again.
- Papers you already have, found by their title, are marked.

Suggestions are saved in `suggestions.json`, next to the database and apart from it: they are not in the library, its counts or the maps. **Search everything** lists them on their own.
A list looks like this. Only `title` is required, and a paper can have its own `topic`. A daily list also has its day, `"daily": "2027-01-04"`:

```json
{ "version": 1, "topic": "Diffusion for imputation", "suggestions": [
  { "title": "…", "authors": ["First Last"], "venue": "NeurIPS", "year": 2026,
    "link": "https://…", "pdfLink": "https://…", "abstract": "…", "why": "…" } ] }
```

## Notes and handwriting on a PDF

The two buttons at the top of a PDF write on its pages:

- **Type a note**: press the button, then click where the note goes. Click its marker to change it, drag the marker to move it.
- **Write by hand**: with an Apple Pencil, the mouse or a finger. Once a pen has been used, fingers scroll; **Finger writes** changes that.
  The eraser takes whole strokes away.

They are listed at the bottom of the paper's Markdown, under *Annotations*, with the highlights:

```
- 📝 Is this a fair baseline? (p. 3) ^note-1x2y3z
- ✏️ Handwriting (p. 4)
- ==Every result is the mean of five runs.== (p. 5)
    With which seeds? ^note-4d5e6f
```

**Put in the text** in the list adds `![[#^note-1x2y3z]]` to your note, which shows the comment there, in the app and in Obsidian.
Comments on highlights have it too, and show the highlighted passage under the comment.

Annotations stored inside a PDF (highlights, underlined and struck passages, comments, text boxes and handwriting made in Adobe, Preview…) are
listed and written in the Markdown in the same way when the PDF is opened. They can be changed and deleted in the app. Shapes and stamps are only counted.

The PDF files are never changed: everything is saved in `database.changes.json`. **Export** downloads a copy of the PDF
with all of it inside, as annotations that other apps can show and change.

## Preprint and official PDF of the same paper

A paper can keep several PDFs. It opens with the official one, and the menu next to the title switches to the others.
If the app doesn't know which one is official, open it and press **This is the official one**.
There is one note for the paper, whichever PDF you read.

Highlights made on another version, in the app or in Adobe, are copied to the same passage of the PDF that opens first, with their
colour and comment, when you open the paper. The passage is found by its words and those around it, so line breaks and small edits don't matter.
The ones that aren't there any more are listed under **Not found in the official version**: open them in their own PDF,
or press **Place by hand** and select the passage. **Move** corrects a copy that is in the wrong place.
Notes and handwriting on the page have no passage to look for: they stay on their version and are listed with a link to it. The other PDFs are never changed.

## Papers to review

**Reviews and dates > Papers to review** in the sidebar lists the submissions a conference asked you to review, with their deadline and status.
Drop their PDFs on that page, or press **+ Add papers**, then give the conference and the deadline once for all of them.
**Open** shows the PDF next to your review, which starts with the usual sections. **Copy review** copies it for the conference's
website, without your highlights and what is under *Private notes*.

Submissions are confidential, so they stay apart from the library: they are not in its lists, search or maps, and their titles are
never looked up online. Their titles are in `database.changes.json`, and in copies of the database
made by the app or `merge_changes.py`, so think of that before sharing one. A PDF marked "confidential review copy" that you drop elsewhere isn't looked up either.
The files are `Reviews/<VENUE>-<YEAR>/<number>.pdf` and `.md`; they stay there if you correct the conference later.
**Delete** removes the PDF, the review and its highlights.

## Working in a local folder

In Chrome or Edge on a computer, **Open a folder** (on the start page, or in Settings) works on a copy
of the app folder without OneDrive or a sign-in. The folder is laid out like the one in OneDrive:

```
database.sqlite   database.changes.json   PDFs/   Notes/   Papers/   Maps/   Reviews/   Dailies/
```

Everything is saved in that folder and nowhere else. It is not synced with OneDrive: copy
`database.changes.json`, `suggestions.json`, `Notes/`, `Papers/`, `Maps/`, `Reviews/` and `Dailies/` back yourself if you want the changes there.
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

## Organising the PDFs and citekeys

PDFs are filed as `PDFs/<VENUE>-<YEAR>/<letter>/<citekey>.pdf`, for example
`PDFs/CVPR-2024/W/Wu2024OpenVocabularyVA.pdf`. The letter is the first one of the citekey, so no folder
gets thousands of files. The venue is the one recorded in the database, written as an acronym.
Papers without a venue go in `PDFs/Others/<letter>/`.

`tools/organise_pdfs.py` brings a local folder of PDFs and the database into that shape. It

- gives papers that share a citekey one each (`Liu2024LargeLM`, `Liu2024LargeLMa`),
- files every PDF it can match to a paper, including the ones in `Others`; the rest stay where they are,
- lists the venues whose acronym it had to guess. Correct a guess with a rule in `shared/venues.json`.

It only shows the plan, and writes it to `organise-report.csv`, unless you pass `--apply`. In Terminal, in this repository's folder:

```
pip3 install pypdf
python3 tools/organise_pdfs.py --root ~/References-Scratch --db ~/References-Scratch/overview.sqlite
python3 tools/organise_pdfs.py --root ~/References-Scratch --db ~/References-Scratch/overview.sqlite --apply
```

The database is backed up next to the original first. If a file can't be moved, all of them are put back.
Add `--changes <path to database.changes.json>` so that papers you have used in the app keep their citekey.
Run it again after each crawl: papers already in place are left alone.
`tools/unique_citekeys.py --db <database> [--apply]` changes only the citekeys.

PDFs in a crawled venue folder are labelled official; the others (Others, _Scratch, …) are labelled "to check",
with a suggestion read from page 1, and confirmed in the app (Edit > My PDF is).
Extra copies of a paper are kept next to the main one as `<citekey>.<source>.pdf`.
Then upload the PDFs, and the database as `database.sqlite`, to the app folder.
For PDFs already on OneDrive, **Tools > Organise PDFs** in the app moves them to the same places.
PDFs whose name could belong to several papers are matched by the title on their first page. The database needs unique citekeys first.

## Getting your changes into the database file

Python tools that read `database.sqlite` directly don't see changes made in the app. Merge them in with:

```
python3 tools/merge_changes.py --db database.sqlite --changes database.changes.json
python3 tools/merge_changes.py --db database.sqlite --changes database.changes.json --gzip
```

The database is backed up first. `--gzip` also writes `database.sqlite.gz`, about a third of the size.
Upload either one: the app opens the newer of the two. Leave `database.changes.json` on OneDrive;
applying it again changes nothing. (**Tools > Download a copy of the database** also gives a merged file.)
