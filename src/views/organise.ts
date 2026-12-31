// "Organise PDFs": find every PDF in the app folder, match it to a reference,
// and move it to PDFs/<VENUE>-<YEAR>/<letter>/<citekey>.pdf after showing the plan.

import { $, app, commit, esc, lib, closePanel, showPanel, today } from "../app";
import type { Article } from "../db";
import * as drive from "../drive";
import { get, set } from "../cache";
import { whichPaper } from "../identify";
import { queryFromFileName } from "../lookup";
import { pdfPathFor } from "../pdf";
import { REVIEWS_FOLDER } from "../reviewfiles";
import { scratchFolder, topicOf } from "../scratch";
import { openAdd } from "./add";
import { openInbox } from "./inbox";

interface Planned {
  file: drive.FileEntry;
  article: Article;
  target: string;
  /** An extra copy, <citekey>.<source>[.n].pdf: it follows the paper's PDF, but isn't the one that opens. */
  extra?: boolean;
}

const MOVING = / \(moving\)$/;
/** On OneDrive: file id -> title of the paper it was found to be, so that clashing PDFs are read only once. */
const CHECKED_KEY = "organise:checked:2";

/** Decide which paper each PDF with an ambiguous name is by reading its first page. */
async function settleClashes(
  clashing: { file: drive.FileEntry; papers: Article[] }[],
  place: (file: drive.FileEntry, article: Article) => void,
): Promise<void> {
  // In a local folder a file's id is its path, which says nothing about what is in it.
  const remember = drive.hasRecycleBin();
  const checked = (remember && (await get<Record<string, string>>(CHECKED_KEY))) || {};
  const queue = [...clashing];
  let done = 0;
  const work = async () => {
    for (let c = queue.shift(); c; c = queue.shift()) {
      const { file, papers } = c;
      $("org-msg").textContent = `Reading ${clashing.length} PDFs whose name could be one of several papers: ${++done} / ${clashing.length}…`;
      let paper = papers.find((a) => a.title === checked[file.id]);
      if (!paper) {
        const fits = await drive.downloadById(file.id).then((bytes) => whichPaper(bytes, papers)).catch(() => []);
        if (fits.length === 1) {
          paper = fits[0];
          checked[file.id] = paper.title;
        } else {
          // The same title and authors twice: the venue folder it is in decides.
          const inFolder = fits.filter((a) => file.path.startsWith(`${pdfPathFor(a).split("/").slice(0, -2).join("/")}/`));
          if (inFolder.length === 1) paper = inFolder[0];
        }
      }
      // Page 1 doesn't say: leave a PDF that is in some paper's place there, and ask about the others.
      paper ??= papers.find((a) => pdfPathFor(a) === file.path);
      if (paper) place(file, paper);
      else unmatched.push(file);
    }
  };
  await Promise.all(Array.from({ length: 4 }, work));
  if (remember && clashing.length) await set(CHECKED_KEY, checked);
}

/** Moves that may fail in a row before giving up on the rest. */
const STOP_AFTER = 10;

let planned: Planned[] = [];
let unmatched: drive.FileEntry[] = [];

export async function openOrganise(): Promise<void> {
  const el = $("organise");
  showPanel("organise");
  el.innerHTML = `<h2>Organise PDFs</h2><p class="muted" id="org-msg">Looking for PDFs in ${esc(drive.place)}…</p>`;
  let files: drive.FileEntry[];
  try {
    files = await drive.listPdfs((n) => ($("org-msg").textContent = `Found ${n} PDFs so far…`));
    // Papers to review are not in the library.
    files = files.filter((f) => !f.path.startsWith(`${REVIEWS_FOLDER}/`));
  } catch (err) {
    $("org-msg").textContent = `Could not list the PDFs: ${(err as Error).message}`;
    return;
  }

  const shared = lib().sharedCitekeys();
  if (shared) {
    $("org-msg").textContent = `${shared} papers in this database share their citekey with another one, so their PDFs can't be told apart. Run tools/unique_citekeys.py on the database first (see the README), upload it, and try again. Nothing was moved.`;
    return;
  }

  const index = lib().pdfNameIndex();
  planned = [];
  unmatched = [];
  let inPlace = 0;
  const known: { citekey: string; title: string; path: string }[] = [];
  let extra = 0;
  let waiting = 0;
  /** PDFs kept in a topic of _Scratch stay there, whatever their name. */
  const inTopics = new Set<string>();
  const copies: { file: drive.FileEntry; key: string }[] = [];
  const clashing: { file: drive.FileEntry; papers: Article[] }[] = [];
  const found = new Set<string>();

  const place = (file: drive.FileEntry, article: Article) => {
    const target = pdfPathFor(article);
    found.add(article.citekey);
    if (target === file.path) {
      inPlace++;
      // Make sure the database knows where it is.
      if (article.pdf_path !== target) known.push({ citekey: article.citekey, title: article.title, path: target });
    } else {
      planned.push({ file, article, target });
    }
  };

  for (const file of files) {
    if (file.path.startsWith(`${scratchFolder()}/`) && topicOf(file.path)) {
      inTopics.add(file.path);
      continue;
    }
    // "(moving)": left by a run that was interrupted halfway through a swap.
    const base = file.name.replace(/\.pdf$/i, "").replace(MOVING, "").toLowerCase();
    // Extra copies filed by tools/organise_pdfs.py: <citekey>.<source>[.n].pdf
    const copy = base.match(/^(.+)\.(official|arxiv|submission|unknown|tocheck)(\.\d+)?$/);
    const papers = index.get(copy ? copy[1] : base) ?? [];
    if (copy) {
      extra++;
      copies.push({ file, key: copy[1] });
    } else if (papers.length > 1) clashing.push({ file, papers });
    else if (papers.length) place(file, papers[0]);
    else if (file.path.startsWith(`${scratchFolder()}/`)) waiting++;
    else unmatched.push(file);
  }

  await settleClashes(clashing, place);

  // A paper that lost its PDF to the paper it really belongs to has none until its own is found.
  for (const a of new Set(clashing.flatMap((c) => c.papers))) {
    if (a.pdf_path && !found.has(a.citekey) && !inTopics.has(a.pdf_path) && !unmatched.some((f) => f.path === a.pdf_path)) {
      known.push({ citekey: a.citekey, title: a.title, path: "" });
    }
  }
  for (const { file, key } of copies) {
    const paper = (index.get(key) ?? []).find((a) => a.citekey.toLowerCase() === key);
    if (!paper) continue;
    const target = `${pdfPathFor(paper).replace(/\/[^/]*$/, "")}/${file.name}`;
    if (target !== file.path) planned.push({ file, article: paper, target, extra: true });
  }
  // One change for all of them: tens of thousands of PDFs must not mean tens of thousands of saves.
  if (known.length) await commit({ kind: "pdfs", items: known, date: today() });
  render(files.length, inPlace, extra, waiting, inTopics.size);
}

function render(total: number, inPlace: number, extra: number, waiting: number, inTopics: number) {
  const el = $("organise");
  el.innerHTML = `
    <h2>Organise PDFs</h2>
    <p class="muted">${total} PDFs found: ${inPlace} already in place, ${planned.length} to move, ${unmatched.length} not matched${
      extra ? `, ${extra} extra copies (e.g. an arXiv version next to the official one)` : ""
    }${inTopics ? `, ${inTopics} left in their topic in ${esc(scratchFolder())}` : ""}.</p>
    ${
      waiting
        ? `<p>${waiting} waiting in <code>${esc(scratchFolder())}</code>. <button class="ghost small" id="org-inbox">Find their papers</button></p>`
        : ""
    }
    ${
      planned.length
        ? `<h3>Moves</h3>
           <ul class="plan">${planned
             .slice(0, 300)
             .map((p) => `<li><code>${esc(p.file.path)}</code><br>→ <code>${esc(p.target)}</code></li>`)
             .join("")}</ul>
           ${planned.length > 300 ? `<p class="muted">…and ${planned.length - 300} more.</p>` : ""}
           <button id="org-run">Move ${planned.length} PDF${planned.length === 1 ? "" : "s"}</button>
           <p class="muted" id="org-progress"></p>`
        : ""
    }
    ${
      unmatched.length
        ? `<h3>Not matched</h3>
           <p class="muted">Their file name isn't a citekey or a crawler file name. Pick the paper, or add it.</p>
           <ul class="plan">${unmatched
             .map(
               (f, i) => `<li><code>${esc(f.path)}</code>
                 <div class="row"><input data-u="${i}" placeholder="Search the library for this paper…" />
                 <button class="ghost small" data-add="${i}">Add as new</button></div>
                 <ul class="hits" id="org-hits-${i}"></ul></li>`,
             )
             .join("")}</ul>`
        : ""
    }
    <button class="ghost" id="org-close">Close</button>`;

  $("org-close").onclick = () => closePanel("organise");
  document.getElementById("org-inbox")?.addEventListener("click", () => void openInbox());
  const run = document.getElementById("org-run");
  if (run) run.onclick = () => void runMoves(run as HTMLButtonElement);

  el.querySelectorAll<HTMLInputElement>("input[data-u]").forEach((input) => {
    let timer: number | undefined;
    input.oninput = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => showMatches(Number(input.dataset.u), input.value), 250);
    };
  });
  el.querySelectorAll<HTMLButtonElement>("button[data-add]").forEach((b) => {
    b.onclick = () => {
      const file = unmatched[Number(b.dataset.add)];
      openAdd(queryFromFileName(file.name), (article) => void moveOne(file, article));
    };
  });
}

function showMatches(i: number, text: string) {
  const list = $(`org-hits-${i}`);
  if (text.trim().length < 3) {
    list.innerHTML = "";
    return;
  }
  const hits = lib().search({ text, limit: 6 });
  list.innerHTML = hits
    .map((a, j) => `<li><button class="hit" data-j="${j}"><span class="title">${esc(a.title)}</span>
      <span class="meta">${esc(a.venue)} ${a.year} · ${esc(a.citekey)}</span></button></li>`)
    .join("");
  list.querySelectorAll<HTMLButtonElement>("button.hit").forEach((b) => {
    b.onclick = async () => {
      b.disabled = true;
      await moveOne(unmatched[i], hits[Number(b.dataset.j)]);
      list.closest("li")!.innerHTML = `<span class="muted">Moved to ${esc(pdfPathFor(hits[Number(b.dataset.j)]))}</span>`;
    };
  });
}

/** Move a PDF to its place; returns where it is now. */
async function move(file: drive.FileEntry, target: string): Promise<string> {
  const folder = target.slice(0, target.lastIndexOf("/"));
  const name = target.slice(target.lastIndexOf("/") + 1);
  try {
    await drive.moveItem(file.id, folder, name);
  } catch (err) {
    // A file is already there: keep both, record the existing one.
    if (!String((err as Error).message).includes("(409)")) throw err;
  }
  return target;
}

async function moveOne(file: drive.FileEntry, article: Article): Promise<void> {
  const path = await move(file, pdfPathFor(article));
  await commit({ kind: "pdf", citekey: article.citekey, title: article.title, path, date: today() });
  app.refresh();
}

async function runMoves(button: HTMLButtonElement) {
  button.disabled = true;
  const progress = $("org-progress");
  let done = 0;
  const failed: string[] = [];
  let batch: { citekey: string; title: string; path: string }[] = [];
  const flush = async () => {
    const items = batch;
    batch = [];
    if (items.length) await commit({ kind: "pdfs", items, date: today() });
  };
  // A PDF standing where another one has to go steps aside first.
  const targets = new Set(planned.map((p) => p.target.toLowerCase()));
  for (const p of planned.filter((x) => targets.has(x.file.path.toLowerCase()))) {
    const cut = p.file.path.lastIndexOf("/");
    const name = p.file.name.replace(/\.pdf$/i, "").replace(MOVING, "") + " (moving).pdf";
    try {
      const item = await drive.moveItem(p.file.id, p.file.path.slice(0, cut), name);
      p.file = { ...p.file, id: item.id, name, path: `${p.file.path.slice(0, cut)}/${name}` };
    } catch (err) {
      failed.push(`${p.file.path}: ${(err as Error).message}`);
    }
  }
  // Several at once, since each move mostly waits for OneDrive. Stop if nothing works.
  const queue = [...planned];
  let failuresInARow = 0;
  const work = async () => {
    for (let p = queue.shift(); p && failuresInARow < STOP_AFTER; p = queue.shift()) {
      try {
        const path = p.target;
        await drive.moveItem(p.file.id, path.slice(0, path.lastIndexOf("/")), path.slice(path.lastIndexOf("/") + 1));
        if (!p.extra) batch.push({ citekey: p.article.citekey, title: p.article.title, path });
        failuresInARow = 0;
      } catch (err) {
        const taken = String((err as Error).message).includes("(409)");
        failed.push(`${p.file.path}: ${taken ? `${p.target} already exists, so this one was left where it is` : (err as Error).message}`);
        if (!taken) failuresInARow++;
      }
      done++;
      if (batch.length >= 50) await flush();
      progress.textContent = `${done} / ${planned.length} done${failed.length ? `, ${failed.length} failed` : ""}…`;
    }
  };
  await Promise.all(Array.from({ length: 4 }, work));
  const stopped = failuresInARow >= STOP_AFTER && done < planned.length;
  await flush();
  app.refresh();
  progress.innerHTML = `${stopped ? `Stopped, because ${STOP_AFTER} moves in a row failed.` : "Done."} ${done - failed.length} moved.${
    failed.length ? `<br>Failed:<br>${failed.slice(0, 50).map(esc).join("<br>")}` : ""
  }`;
  await app.store?.save();
}
