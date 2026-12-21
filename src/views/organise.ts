// "Organise PDFs": find every PDF in the app folder, match it to a reference,
// and move it to PDFs/<VENUE>-<YEAR>/<citekey>.pdf after showing the plan.

import { $, app, commit, esc, lib, showPanel, today } from "../app";
import type { Article } from "../db";
import * as drive from "../onedrive";
import { queryFromFileName } from "../lookup";
import { pdfPathFor } from "../pdf";
import { openAdd } from "./add";

interface Planned {
  file: drive.FileEntry;
  article: Article;
  target: string;
}

let planned: Planned[] = [];
let unmatched: drive.FileEntry[] = [];

export async function openOrganise(): Promise<void> {
  const el = $("organise");
  showPanel("organise");
  el.innerHTML = `<h2>Organise PDFs</h2><p class="muted" id="org-msg">Looking for PDFs in your OneDrive app folder…</p>`;
  let files: drive.FileEntry[];
  try {
    files = await drive.listPdfs((n) => ($("org-msg").textContent = `Found ${n} PDFs so far…`));
  } catch (err) {
    $("org-msg").textContent = `Could not list the PDFs: ${(err as Error).message}`;
    return;
  }

  const index = lib().pdfNameIndex();
  planned = [];
  unmatched = [];
  let inPlace = 0;
  for (const file of files) {
    const base = file.name.replace(/\.pdf$/i, "").toLowerCase();
    const article = index.get(base);
    if (!article) {
      unmatched.push(file);
      continue;
    }
    const target = pdfPathFor(article);
    if (target === file.path) {
      inPlace++;
      // Make sure the database knows where it is.
      if (article.pdf_path !== target) {
        await commit({ kind: "pdf", citekey: article.citekey, title: article.title, path: target, date: today() });
      }
    } else {
      planned.push({ file, article, target });
    }
  }
  render(files.length, inPlace);
}

function render(total: number, inPlace: number) {
  const el = $("organise");
  el.innerHTML = `
    <h2>Organise PDFs</h2>
    <p class="muted">${total} PDFs found: ${inPlace} already in place, ${planned.length} to move, ${unmatched.length} not matched.</p>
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

  $("org-close").onclick = () => showPanel(null);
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

async function moveOne(file: drive.FileEntry, article: Article): Promise<void> {
  const target = pdfPathFor(article);
  const folder = target.slice(0, target.lastIndexOf("/"));
  const name = target.slice(target.lastIndexOf("/") + 1);
  try {
    await drive.moveItem(file.id, folder, name);
  } catch (err) {
    // A file is already there: keep both, record the existing one.
    if (!String((err as Error).message).includes("(409)")) throw err;
  }
  await commit({ kind: "pdf", citekey: article.citekey, title: article.title, path: target, date: today() });
  app.refresh();
}

async function runMoves(button: HTMLButtonElement) {
  button.disabled = true;
  const progress = $("org-progress");
  let done = 0;
  const failed: string[] = [];
  for (const p of planned) {
    try {
      await moveOne(p.file, p.article);
    } catch (err) {
      failed.push(`${p.file.path}: ${(err as Error).message}`);
    }
    done++;
    progress.textContent = `${done} / ${planned.length} moved${failed.length ? `, ${failed.length} failed` : ""}…`;
  }
  progress.innerHTML = `Done. ${done - failed.length} moved.${
    failed.length ? `<br>Failed:<br>${failed.map(esc).join("<br>")}` : ""
  }`;
  await app.store?.save();
}
