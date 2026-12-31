// "Check PDFs": read page 1 of every PDF in a folder and list the ones that aren't
// the paper their citekey says. Only reads; nothing is moved, changed or deleted.

import { $, esc, lib, pdfRoot, showPanel } from "../app";
import { get, set } from "../cache";
import { normTitle, type Article } from "../db";
import * as drive from "../drive";
import { isPaper, readPageOne, type Verdict } from "../identify";

/** What was found in one PDF. Kept on this device, so that a check can go on where it stopped. */
interface Result {
  id: string;
  modified: string;
  /** Title of the paper it was compared with. */
  title: string;
  verdict: Verdict;
  shown: string;
  arxiv: string;
}

type Checked = Result & { file: Awaited<ReturnType<typeof drive.listFolder>>[number]; paper: Article };

const LISTS: [Verdict, string, string][] = [
  ["other", "Another paper", "Neither the title nor the authors are on page 1."],
  ["retitled", "Same authors, another title", "Probably an earlier version, or a title that changed."],
  ["unreadable", "Couldn't be compared", "Page 1 has no text, for example because it is a scan."],
];

/** Goes up with each check, so that an older one still running stops. */
let current = 0;

export function openCheck(): void {
  const el = $("check");
  showPanel("check");
  const folders = lib().pdfFolders(pdfRoot());
  current++;
  el.innerHTML = `
    <h2>Check PDFs</h2>
    <p class="muted">Compares page 1 of each PDF with its paper's title. It only lists what doesn't match: nothing is moved or deleted.</p>
    ${
      folders.length
        ? `<div class="row"><select id="check-folder" class="grow" aria-label="Folder">${folders
            .map((f) => `<option value="${esc(f.value)}">${esc(f.value.slice(pdfRoot().length + 1))} (${f.count.toLocaleString()})</option>`)
            .join("")}</select><button id="check-run">Check</button><button id="check-stop" class="ghost" hidden>Stop</button></div>`
        : `<p>No PDFs are recorded yet. Run Organise PDFs first.</p>`
    }
    <p class="muted" id="check-msg" role="status"></p>
    <div id="check-results"></div>`;
  if (!folders.length) return;
  $("check-run").onclick = () => void run($<HTMLSelectElement>("check-folder").value);
  $("check-stop").onclick = () => current++;
  $("check").closest("dialog")!.addEventListener("close", () => current++, { once: true });
}

async function run(folder: string): Promise<void> {
  const mine = ++current;
  const running = () => mine === current;
  const msg = $("check-msg");
  const busy = (on: boolean) => {
    $<HTMLButtonElement>("check-run").disabled = on;
    $<HTMLSelectElement>("check-folder").disabled = on;
    $("check-stop").hidden = !on;
  };
  busy(true);
  $("check-results").innerHTML = "";
  msg.textContent = "Listing the PDFs…";
  const cacheKey = `pdfcheck:${folder}`;
  const before = new Map(((await get<Result[]>(cacheKey)) ?? []).map((r) => [r.id, r]));
  const results: Checked[] = [];
  const failed: string[] = [];
  let unknown = 0;
  try {
    const files = (await drive.listFolder(folder, 3)).filter((f) => /\.pdf$/i.test(f.name));
    const index = lib().pdfNameIndex();
    const queue = files.flatMap((file) => {
      const base = file.name.replace(/\.pdf$/i, "").toLowerCase();
      const copy = base.match(/^(.+)\.(official|arxiv|submission|unknown|tocheck)(\.\d+)?$/);
      const papers = index.get(copy ? copy[1] : base) ?? [];
      // The citekey counts before the crawler's file name.
      const paper = papers.find((a) => a.pdf_path === file.path) ?? papers.find((a) => a.citekey.toLowerCase() === (copy ? copy[1] : base)) ?? papers[0];
      if (!paper) unknown++;
      return paper ? [{ file, paper }] : [];
    });
    const total = queue.length;
    let done = 0;
    const save = () => set(cacheKey, [...before.values()]);
    const work = async () => {
      for (let next = queue.shift(); next && running(); next = queue.shift()) {
        const { file, paper } = next;
        let r = before.get(file.id);
        if (!r || r.modified !== file.lastModified || r.title !== paper.title) {
          try {
            const page = await readPageOne(await drive.downloadById(file.id));
            r = { id: file.id, modified: file.lastModified, title: paper.title, verdict: isPaper(page, paper), shown: page.title, arxiv: page.arxiv };
            before.set(file.id, r);
          } catch (err) {
            failed.push(`${file.path}: ${(err as Error).message}`);
          }
        }
        if (r) results.push({ ...r, file, paper });
        done++;
        if (!running()) break;
        if (done % 50 === 0) await save();
        const wrong = results.filter((x) => x.verdict === "other").length;
        msg.textContent = `${done.toLocaleString()} / ${total.toLocaleString()} read, ${wrong} that ${wrong === 1 ? "is" : "are"} another paper…`;
      }
    };
    await Promise.all(Array.from({ length: 4 }, work));
    await save();
    if (!msg.isConnected) return;
    show(folder, results, failed, total, unknown);
  } catch (err) {
    msg.textContent = `Could not check the PDFs: ${(err as Error).message}`;
  } finally {
    if (msg.isConnected) busy(false);
  }
}

function show(folder: string, results: Checked[], failed: string[], total: number, unknown: number): void {
  const checked = results.length + failed.length;
  const same = results.filter((r) => r.verdict === "same").length;
  $("check-msg").textContent =
    `${checked < total ? `Stopped after ${checked.toLocaleString()} of ${total.toLocaleString()} PDFs; Check goes on from there. ` : ""}` +
    `${same.toLocaleString()} of ${checked.toLocaleString()} are the right paper.` +
    (unknown ? ` ${unknown} more have a name that isn't a citekey; Organise PDFs lists them.` : "");
  const bad = results.filter((r) => r.verdict !== "same").sort((a, b) => a.file.path.localeCompare(b.file.path));
  $("check-results").innerHTML =
    LISTS.map(([verdict, name, why]) => {
      const list = bad.filter((r) => r.verdict === verdict);
      return list.length ? `<h3>${name} (${list.length})</h3><p class="muted">${why}</p><ul class="plan">${list.map(row).join("")}</ul>` : "";
    }).join("") +
    (failed.length ? `<h3>Couldn't be downloaded (${failed.length})</h3><ul class="plan">${failed.slice(0, 50).map((f) => `<li>${esc(f)}</li>`).join("")}</ul>` : "") +
    (bad.length ? `<button id="check-csv" class="ghost">Download the list (CSV)</button>` : "");
  if (bad.length) $("check-csv").onclick = () => saveCsv(folder, bad);
}

/** The paper of the library that the PDF seems to be. */
const really = (r: Checked) => (r.verdict === "other" && r.shown ? lib().byNormTitle([normTitle(r.shown)])[0] : undefined);
const date = (r: Checked) => r.file.lastModified.slice(0, 10);

function row(r: Checked): string {
  const own = really(r);
  const links = [
    r.file.webUrl && [r.file.webUrl, "Open the PDF"],
    r.paper.pdf_link && [r.paper.pdf_link, "Right PDF online"],
    r.paper.link && [r.paper.link, "Paper page"],
  ].filter((l): l is string[] => !!l && /^https?:/.test(l[0]));
  return `<li><code>${esc(r.file.path)}</code><br>
    Should be: ${esc(r.paper.title)}<br>
    ${r.shown ? `Page 1 says: ${esc(r.shown)}${own ? ` (<code>${esc(own.citekey)}</code> in your library)` : ""}<br>` : ""}
    <span class="muted">${r.arxiv ? `arXiv ${esc(r.arxiv)} · ` : ""}file of ${date(r)}</span>
    ${links.map(([url, text]) => ` · <a href="${esc(url)}" target="_blank" rel="noopener">${text}</a>`).join("")}</li>`;
}

function saveCsv(folder: string, list: Checked[]): void {
  // A leading = + - @ would be run as a formula by Excel.
  const cell = (s: unknown) => `"${String(s ?? "").replace(/^(?=[=+\-@])/, "'").replace(/"/g, '""')}"`;
  const lines = [
    ["file", "citekey", "result", "should be", "page 1 says", "arxiv", "file date", "right pdf"],
    ...list.map((r) => [r.file.path, r.paper.citekey, r.verdict, r.paper.title, r.shown, r.arxiv, date(r), r.paper.pdf_link]),
  ].map((l) => l.map(cell).join(","));
  const url = URL.createObjectURL(new Blob(["\ufeff" + lines.join("\n")], { type: "text/csv" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: `check-${folder.split("/").pop()}.csv` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
