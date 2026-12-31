// "Import a CSV list": bring a reading list into the library.
// Columns (header row, any order, all optional except one of title/pdf):
//   title, pdf, tags, projects, status
// Tags and projects are separated by ";" or ",". Status is a name ("To Read") or code (-1).

import { $, closePanel, commit, esc, lib, readFile, showPanel } from "../app";
import { normTitle, splitList, type Article } from "../db";
import { queryFromFileName } from "../lookup";
import { openAdd } from "./add";

interface Row {
  title: string;
  pdf: string;
  tags: string[];
  projects: string[];
  status: number | null;
}

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') (cell += '"'), i++;
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") row.push(cell), (cell = "");
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell), rows.push(row), (row = []), (cell = "");
    } else cell += c;
  }
  if (cell || row.length) row.push(cell), rows.push(row);
  return rows.filter((r) => r.some((c) => c.trim()));
}

function toRows(table: string[][]): Row[] {
  const header = table[0].map((h) => h.trim().toLowerCase());
  const col = (name: string) => header.indexOf(name);
  const statuses = lib().statuses();
  return table.slice(1).map((r) => {
    const get = (name: string) => (col(name) >= 0 ? (r[col(name)] ?? "").trim() : "");
    const s = get("status");
    const status =
      s === "" ? null : /^-?\d+$/.test(s) ? Number(s) : statuses.find((x) => x.meaning.toLowerCase() === s.toLowerCase())?.read ?? null;
    return {
      title: get("title"),
      pdf: get("pdf").split("/").pop()!.replace(/\.pdf$/i, ""),
      tags: splitList(get("tags")),
      projects: splitList(get("projects")),
      status,
    };
  });
}

function match(row: Row, index: Map<string, Article>, byTitle: Map<string, Article>): Article | undefined {
  const exact = (row.pdf && index.get(row.pdf.toLowerCase())) || (row.title ? byTitle.get(normTitle(row.title)) : undefined);
  if (exact) return exact;
  // Fall back to the words of the file name ("...-denoising-diffusion-probabilistic-models-Paper"),
  // accepted only when they point to exactly one paper.
  const words = (row.title || queryFromFileName(row.pdf)).split(/\s+/).filter((w) => w.length > 2);
  if (words.length < 3 || /^\d{4}\.\d{4,5}/.test(words[0])) return undefined;
  const hits = lib().search({ text: words.join(" "), limit: 2 });
  return hits.length === 1 ? hits[0] : undefined;
}

async function applyRow(row: Row, a: Article) {
  const tags = [...new Set([...splitList(a.tags), ...row.tags])];
  if (row.tags.length) await commit({ kind: "tags", citekey: a.citekey, title: a.title, tags });
  for (const project of row.projects) await commit({ kind: "assign", citekey: a.citekey, title: a.title, project, on: true });
  if (row.status !== null) await commit({ kind: "status", citekey: a.citekey, title: a.title, read: row.status });
}

export function openImport(): void {
  const el = $("import");
  showPanel("import");
  el.innerHTML = `
    <h2>Import a CSV list</h2>
    <p class="muted">Columns: <code>title, pdf, tags, projects, status</code>. Rows are matched to the library by PDF name/citekey or title.
      Matched papers get the tags, projects and status. The others can be added one by one.</p>
    <label class="file">CSV file<input id="imp-file" type="file" accept=".csv,text/csv" /></label>
    <div id="imp-result"></div>
    <button class="ghost" id="imp-close">Close</button>`;
  $("imp-close").onclick = () => closePanel("import");
  ($("imp-file") as HTMLInputElement).onchange = async (e) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    const text = new TextDecoder().decode(await readFile(file));
    const rows = toRows(parseCsv(text));
    const index = new Map<string, Article>();
    for (const [name, papers] of lib().pdfNameIndex()) index.set(name, papers.find((a) => a.citekey.toLowerCase() === name) ?? papers[0]);
    const byTitle = new Map<string, Article>();
    for (const a of index.values()) byTitle.set(normTitle(a.title), a);

    const missing: Row[] = [];
    let matched = 0;
    for (const row of rows) {
      const a = match(row, index, byTitle);
      if (a) {
        await applyRow(row, a);
        matched++;
      } else missing.push(row);
    }
    $("imp-result").innerHTML = `
      <p>${matched} of ${rows.length} rows matched and updated.</p>
      ${
        missing.length
          ? `<p>Not in the library yet:</p><ul class="plan">${missing
              .map((r, i) => `<li>${esc(r.title || r.pdf)} <span class="muted">${esc(r.tags.join(", "))}</span>
                 <button class="ghost small" data-m="${i}">Add</button></li>`)
              .join("")}</ul>`
          : ""
      }`;
    $("imp-result").querySelectorAll<HTMLButtonElement>("button[data-m]").forEach((b) => {
      b.onclick = () => {
        const row = missing[Number(b.dataset.m)];
        // Pre-fill with the title, or the PDF name (often an arXiv id).
        openAdd(row.title || queryFromFileName(row.pdf), async (a) => {
          await applyRow(row, a);
          b.closest("li")!.innerHTML = `<span class="muted">Added as ${esc(a.citekey)}</span>`;
        });
      };
    });
  };
}
