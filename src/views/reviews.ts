// "Papers to review": submissions a conference asked the user to review, with their
// deadline, status, PDF and review. They are not in the library.

import { $, app, closePanel, commit, esc, lib, online, openPanel, readFile } from "../app";
import type { Review } from "../db";
import * as drive from "../drive";
import { addReview, asPaper, deleteReview, loadReview, readSubmission, updateReview } from "../reviewfiles";
import { shortVenue } from "../venues";

const STATUS: Record<Review["status"], string> = { todo: "To review", started: "In progress", submitted: "Submitted" };

let shown: Review[] = [];
let message = "";
/** Drops the papers' callbacks of a form that was replaced by another one. */
let form = 0;
let editing: Review | null = null;

export function initReviews(): void {
  app.showReviews = showReviews;
  app.addReviews = addReviews;
  $("reviews").addEventListener("click", (e) => void onClick(e));
  $("reviews").addEventListener("change", (e) => void onChange(e));
}

function showReviews(on: boolean): void {
  if (on) {
    app.showProject(null);
    app.showToday(false);
    app.showWriting(null);
    app.showCalendar(false);
  }
  if (on && app.openTopic !== null) app.showTopic(null);
  const opened = on && !app.openReviews;
  app.openReviews = on;
  $("library").classList.toggle("on-reviews", on);
  if (opened) message = "";
  if (on) render();
  app.navChanged();
  if (opened) window.scrollTo({ top: 0 });
}

function changed(text: string): void {
  message = text;
  if (app.openReviews) render();
  app.navChanged();
}

// ---------- The list ----------

/** Days from today to a YYYY-MM-DD date, both in local time. */
function daysTo(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  const now = new Date();
  return Math.round((new Date(y, m - 1, d).getTime() - new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) / 86_400_000);
}

function dueHtml(r: Review): string {
  if (!r.due) return "No deadline";
  const [y, m, d] = r.due.split("-").map(Number);
  const date = new Date(y, m - 1, d).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  if (r.status === "submitted") return `Due ${date}`;
  const n = daysTo(r.due);
  const left = n < 0 ? `${-n} day${n === -1 ? "" : "s"} late` : n === 0 ? "today" : n === 1 ? "tomorrow" : `in ${n} days`;
  return `<span class="due ${n < 0 ? "late" : n <= 7 ? "soon" : ""}">Due ${date}, ${left}</span>`;
}

const button = (act: string, label: string, ghost = true) => `<button type="button" class="small ${ghost ? "ghost" : ""}" data-act="${act}">${label}</button>`;

const itemHtml = (r: Review) => `<li data-review="${shown.indexOf(r)}" class="${r.status}">
    <button type="button" class="title" data-act="open">${esc(r.title)}</button>
    <span class="meta">${r.number ? `Paper ${esc(r.number)} · ` : ""}${dueHtml(r)}${r.pdf ? "" : " · No PDF yet"}</span>
    <div class="row wrap">
      <select data-status aria-label="Status of this review">${Object.entries(STATUS)
        .map(([k, label]) => `<option value="${k}" ${k === r.status ? "selected" : ""}>${label}</option>`)
        .join("")}</select>
      ${button("open", r.pdf ? "Open" : "Write review", false)}
      ${button("copy", "Copy review")}
      ${button("edit", "Edit")}
      ${r.link ? `<a class="small" href="${esc(r.link)}" target="_blank" rel="noopener">Submission page</a>` : ""}
      ${button("delete", "Delete")}
    </div>
  </li>`;

function groupHtml(name: string, list: Review[]): string {
  const left = list.filter((r) => r.status !== "submitted");
  return `<h3>${esc(name)} <span class="muted">${left.length ? `${left.length} of ${list.length} left` : "all submitted"}</span></h3>
    <ul>${[...left, ...list.filter((r) => r.status === "submitted")].map(itemHtml).join("")}</ul>`;
}

function render(): void {
  if (!online()) return;
  shown = lib().reviews();
  // Groups come in the order of their first deadline still to meet.
  const groups = new Map<string, Review[]>();
  for (const r of [...shown.filter((x) => x.status !== "submitted"), ...shown.filter((x) => x.status === "submitted")]) {
    const name = `${shortVenue(r.venue)} ${r.year}`;
    groups.set(name, [...(groups.get(name) ?? []), r]);
  }
  const all = [...groups];
  const done = all.filter(([, list]) => list.every((r) => r.status === "submitted"));
  const wasOpen = $("reviews").querySelector("details")?.open;
  $("reviews").innerHTML = `
    <h2>Papers to review</h2>
    <p class="muted">Drop the PDFs of submissions here. They stay apart from your library, and nothing about them is looked up online.</p>
    <div class="row wrap">${button("add", "+ Add papers", false)}</div>
    <p class="muted" role="status">${esc(message)}</p>
    ${shown.length ? "" : `<p class="muted">Nothing to review.</p>`}
    ${all.filter((g) => !done.includes(g)).map((g) => groupHtml(...g)).join("")}
    ${done.length ? `<details ${wasOpen ? "open" : ""}><summary>Finished conferences (${done.length})</summary>${done.map((g) => groupHtml(...g)).join("")}</details>` : ""}`;
}

const reviewAt = (el: HTMLElement): Review | undefined => shown[Number(el.closest<HTMLElement>("[data-review]")?.dataset.review ?? -1)];

async function onChange(e: Event): Promise<void> {
  const select = e.target as HTMLSelectElement;
  const r = reviewAt(select);
  if (!r || !select.matches("[data-status]")) return;
  await commit({ kind: "review", review: { ...r, status: select.value as Review["status"] } });
  changed("");
}

async function onClick(e: Event): Promise<void> {
  const b = (e.target as HTMLElement).closest<HTMLElement>("[data-act]");
  if (!b) return;
  if (b.dataset.act === "add") return addReviews([]);
  const r = reviewAt(b);
  if (!r) return;
  if (b.dataset.act === "open") await (await import("../reader")).openPaper(asPaper(r));
  if (b.dataset.act === "edit") openEdit(r);
  if (b.dataset.act === "copy") await copy(r, b);
  if (b.dataset.act === "delete") await remove(r);
}

async function copy(r: Review, b: HTMLElement): Promise<void> {
  try {
    // Safari only lets a page copy right after a click, so it gets the text as a promise.
    const text = loadReview(r);
    text.catch(() => undefined);
    const blob = text.then((t) => new Blob([t], { type: "text/plain" }));
    // The browser hides why the promise failed: wait for it too.
    await Promise.all([text, navigator.clipboard.write([new ClipboardItem({ "text/plain": blob })])]);
    b.textContent = "Copied";
  } catch (err) {
    changed(`Not copied: ${(err as Error).message}.`);
  }
}

async function remove(r: Review): Promise<void> {
  const where = drive.hasRecycleBin() ? "The files go to the OneDrive recycle bin." : "The files are deleted from this computer.";
  if (!confirm(`Delete "${r.title}", with its PDF and your review? ${where}`)) return;
  try {
    await deleteReview(r);
    changed("Deleted.");
  } catch (err) {
    changed(`Not deleted: ${(err as Error).message}`);
  }
}

// ---------- Adding and editing ----------

const input = (label: string, name: string, value: string | number, extra = "", cls = "") =>
  `<label class="${cls}">${label}<input name="${name}" value="${esc(value)}" ${extra} autocomplete="off" /></label>`;

/** The fields that all papers of a conference share. */
const sharedFields = (r: { venue: string; year: number; due: string }) => `
  <div class="row">
    ${input("Conference", "venue", r.venue, `list="venue-list" placeholder="CVPR" required`, "grow")}
    ${input("Year", "year", r.year || "", `type="number" min="1990" max="2100" required`, "number")}
  </div>
  ${input("Review deadline", "due", r.due, `type="date"`)}`;

const paperFields = (r: { title: string; number: string; link: string }) => `
  ${input("Title", "title", r.title, "required")}
  <div class="row">
    ${input("Paper number", "number", r.number, "", "number")}
    ${input("Submission page (link)", "link", r.link, `type="url" pattern="https?://.+" placeholder="https://openreview.net/…"`, "grow")}
  </div>`;

const field = (root: ParentNode, name: string) => root.querySelector<HTMLInputElement>(`[name=${name}]`)!;
const text = (root: ParentNode, name: string) => field(root, name).value.trim();
const shared = (root: ParentNode) => ({ venue: text(root, "venue"), year: Number(text(root, "year")), due: text(root, "due") });
const own = (root: ParentNode) => ({ title: text(root, "title"), number: text(root, "number"), link: text(root, "link") });

const isOpen = () => $("review").closest("dialog")!.open;

/** The bytes of a paper still in the form, and what to do once it is stored. */
const waiting = new WeakMap<Element, { bytes: Uint8Array | null; saved?: () => Promise<void> }>();

/** Open the form for new papers, or add these PDFs to the one that is open. */
async function addReviews(files: File[], saved?: () => Promise<void>): Promise<void> {
  if (!online()) return;
  if (isOpen() && editing) {
    if (files.length === 1) {
      const list = new DataTransfer();
      list.items.add(files[0]);
      field($("review"), "pdf").files = list.files;
    }
    return;
  }
  if (!isOpen()) openAdd();
  const mine = form;
  const papers = $("review").querySelector<HTMLElement>("[data-papers]")!;
  if (!files.length) return addRow(papers, "", null);
  const msg = $("review").querySelector<HTMLElement>("[role=status]")!;
  // An empty paper was only there to type in.
  for (const row of papers.children) if (!waiting.get(row)?.bytes && !text(row, "title")) row.remove();
  const failed: string[] = [];
  for (const file of files) {
    msg.textContent = `Reading ${file.name}…`;
    const bytes = await readFile(file);
    if (!new TextDecoder("latin1").decode(bytes.subarray(0, 1024)).includes("%PDF")) {
      failed.push(file.name);
      continue;
    }
    const found = await readSubmission(bytes, file.name);
    // The form was closed, or another one opened, while reading.
    if (mine !== form || !isOpen()) return;
    addRow(papers, file.name, { bytes, saved }, found);
    if (found.venue && !field($("review"), "venue").dataset.typed) {
      field($("review"), "venue").value = shortVenue(found.venue);
      field($("review"), "year").value = String(found.year);
      dueOf(found.venue, found.year);
    }
  }
  msg.textContent = failed.length ? `Not a PDF: ${failed.join(", ")}` : "";
}

/** The deadline given to other papers of the conference. */
function dueOf(venue: string, year: number): void {
  const same = lib().reviews().find((r) => r.due && shortVenue(r.venue) === shortVenue(venue) && r.year === year);
  const due = field($("review"), "due");
  if (!due.dataset.typed) due.value = same?.due ?? "";
}

function addRow(papers: HTMLElement, fileName: string, paper: { bytes: Uint8Array; saved?: () => Promise<void> } | null, found = { title: "", number: "" }): void {
  const row = document.createElement("div");
  row.className = "new-paper";
  row.innerHTML = `<p class="file-name">${fileName ? `<code>${esc(fileName)}</code>` : "Without a PDF for now"}<button type="button" class="link" data-remove>Remove</button></p>
    ${paperFields({ ...found, link: "" })}<p class="warn" hidden></p>`;
  row.querySelector<HTMLElement>("[data-remove]")!.onclick = () => row.remove();
  waiting.set(row, paper ?? { bytes: null });
  papers.append(row);
}

function openAdd(): void {
  form++;
  editing = null;
  // Papers of a conference often come in several times: start with the last one.
  const last = lib().reviews().sort((a, b) => b.added.localeCompare(a.added))[0];
  const recent = last && last.status !== "submitted" ? last : null;
  $("review").innerHTML = `
    <h2>Add papers to review</h2>
    <form>
      ${sharedFields(recent ?? { venue: "", year: new Date().getFullYear(), due: "" })}
      <div data-papers></div>
      <p class="muted" role="status"></p>
      <div class="row wrap">
        <label class="small button ghost">Choose PDFs<input type="file" accept="application/pdf,.pdf" multiple hidden /></label>
        <button>Save</button>
      </div>
    </form>`;
  const f = $("review").querySelector("form")!;
  for (const name of ["venue", "year", "due"]) field(f, name).oninput = () => (field(f, name).dataset.typed = "1");
  field(f, "venue").onchange = field(f, "year").onchange = () => dueOf(text(f, "venue"), Number(text(f, "year")));
  f.querySelector<HTMLInputElement>("input[type=file]")!.onchange = (e) => {
    const el = e.target as HTMLInputElement;
    const files = [...(el.files ?? [])];
    el.value = "";
    if (files.length) void addReviews(files);
  };
  f.onsubmit = (e) => {
    e.preventDefault();
    void saveNew(f, form);
  };
  openPanel("review");
}

async function saveNew(f: HTMLFormElement, mine: number): Promise<void> {
  const save = f.querySelector<HTMLButtonElement>("button:not([type])")!;
  const msg = f.querySelector<HTMLElement>("[role=status]")!;
  const rows = [...f.querySelectorAll<HTMLElement>(".new-paper")];
  if (!rows.length) {
    msg.textContent = "Drop a PDF here, or choose one.";
    return;
  }
  save.disabled = true;
  const common = shared(f);
  let added = 0;
  for (const row of rows) {
    const paper = waiting.get(row)!;
    msg.textContent = `Saving ${added + 1} of ${rows.length}…`;
    try {
      await addReview({ ...common, ...own(row) }, paper.bytes);
      row.remove();
      added++;
    } catch (err) {
      const warn = row.querySelector<HTMLElement>(".warn")!;
      warn.hidden = false;
      warn.textContent = `Not saved: ${(err as Error).message}`;
      continue;
    }
    // The paper is stored: a copy left in _Scratch is not worth an error.
    await paper.saved?.().catch(() => undefined);
  }
  save.disabled = false;
  msg.textContent = "";
  if (added) {
    if (!app.openReviews) app.showReviews(true);
    changed(`Added ${added} paper${added === 1 ? "" : "s"}.`);
  }
  if (added === rows.length && mine === form) closePanel("review");
}

function openEdit(r: Review): void {
  form++;
  editing = r;
  $("review").innerHTML = `
    <h2>Edit</h2>
    <form>
      ${sharedFields({ ...r, venue: shortVenue(r.venue) })}
      ${paperFields(r)}
      <label>${r.pdf ? "Replace the PDF, for example with a revised version" : "PDF"}<input type="file" name="pdf" accept="application/pdf,.pdf" /></label>
      <p class="muted" role="status"></p>
      <button>Save</button>
    </form>`;
  const f = $("review").querySelector("form")!;
  f.onsubmit = async (e) => {
    e.preventDefault();
    const msg = f.querySelector<HTMLElement>("[role=status]")!;
    msg.textContent = "Saving…";
    try {
      const file = field(f, "pdf").files?.[0];
      await updateReview(r, { ...shared(f), ...own(f) }, file && (await readFile(file)));
      closePanel("review");
      changed("Saved.");
    } catch (err) {
      msg.textContent = `Not saved: ${(err as Error).message}`;
    }
  };
  openPanel("review");
}
