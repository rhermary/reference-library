// The page of a project: its notes (Notes/<project>/), its mind maps and its papers.

import { $, app, esc, lib, online } from "../app";
import { citeLabel } from "../cite";
import { NOT_READ, TO_READ, type Article } from "../db";
import { icon } from "../icons";
import { mapPath, sameFolder } from "../mapfiles";
import { cleanName, firstWords, folderOf, isDrawing, nameOf, pageModified, projectFolder, projectPages } from "../pages";
import { shortVenue } from "../venues";
import { allMaps } from "./nav";
import { showPapers } from "./sidebar";
import { openFound, openNew } from "./writing";

const FEW_NOTES = 8;
const FEW_PAPERS = 12;
const MOST = 2000;
/** What is left to read first, what was set aside last. */
const ORDER = [TO_READ, NOT_READ, 5, 2, 1, 3, 4];

let papers: Article[] = [];
let allNotes = false;
let naming: "note" | "map" | null = null;
let problem = "";
let drawn = "";

export function initProject(): void {
  app.showProject = showProject;
  app.projectChanged = render;
  $("project").addEventListener("click", (e) => void onClick(e));
  $("project").addEventListener("submit", (e) => {
    e.preventDefault();
    void create((e.target as HTMLFormElement).querySelector("input")!.value);
  });
  $("project").addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !naming) return;
    const kind = naming;
    naming = null;
    render();
    $("project").querySelector<HTMLElement>(`[data-act=new-${kind}]`)?.focus();
  });
}

function showProject(name: string | null): void {
  if (name === app.openProject) return;
  if (name !== null) app.showTopic(null);
  app.openProject = name;
  $("library").classList.toggle("on-project", name !== null);
  naming = null;
  problem = "";
  allNotes = false;
  app.navChanged();
  if (name !== null) window.scrollTo({ top: 0 });
}

const day = (iso: string) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "");
const nameForm = (label: string) =>
  `<form class="row"><input placeholder="${label}" aria-label="${label}" required /><button class="small">Create</button></form>${problem ? `<p class="warn">${esc(problem)}</p>` : ""}`;

function noteHtml(path: string, project: string): string {
  const name = isDrawing(path) ? `✎ ${nameOf(path).replace(/\.excalidraw$/i, "")}` : nameOf(path);
  // Of a folder inside the project's.
  const inside = folderOf(path).slice(projectFolder(project).length + 1);
  const more = [inside, isDrawing(path) ? "Drawing" : firstWords(path)].filter(Boolean).join(" · ");
  return `<li><button data-note-file="${esc(path)}"><span class="title">${esc(name)}</span><span class="muted">${esc(more) || "Empty"}</span></button></li>`;
}

const paperHtml = (a: Article, n: number) => `<li class="status-card" data-status="${a.read}" data-n="${n}">
    <button class="paper" data-act="paper"><span class="title">${esc(a.title)}</span><span class="meta">${esc([citeLabel(a).replace(/, \d+$/, ""), [shortVenue(a.venue), a.year].filter(Boolean).join(" ")].filter(Boolean).join(" · "))}</span></button>
    ${a.pdf_path ? `<button class="small ghost" data-act="open">Open PDF</button>` : ""}
  </li>`;

function render(): void {
  const project = app.openProject;
  if (project === null) return;
  const l = lib();
  const place = (a: Article) => (ORDER.includes(a.read) ? ORDER.indexOf(a.read) : ORDER.length);
  const all = l.search({ project, limit: MOST }).sort((a, b) => place(a) - place(b));
  papers = all.slice(0, FEW_PAPERS);
  const statuses = l
    .statuses()
    .map((s) => ({ ...s, n: all.filter((a) => a.read === s.read).length }))
    .filter((s) => s.n)
    .sort((a, b) => ORDER.indexOf(a.read) - ORDER.indexOf(b.read));
  const notes = online() ? projectPages(project).sort((a, b) => (pageModified(b) || "9").localeCompare(pageModified(a) || "9")) : [];
  const maps = allMaps().filter((m) => sameFolder(m.folder, project));
  const head = (title: string, n: number, button: string) => `<div class="project-head"><h3>${title} <span class="n">${n || ""}</span></h3>${button}</div>`;
  const html = `
    <h2>${esc(project)}</h2>
    <div class="project-grid ${online() ? "" : "alone"}">
      ${
        online()
          ? `<div>
        <section class="card" aria-label="Notes">
          ${head("Notes", notes.length, `<button class="small" data-act="new-note">+ Note</button>`)}
          ${naming === "note" ? nameForm("Note name") : ""}
          ${notes.length ? `<ul class="project-files">${(allNotes ? notes : notes.slice(0, FEW_NOTES)).map((p) => noteHtml(p, project)).join("")}</ul>` : `<p class="muted">No notes yet. They are kept in <code>${esc(projectFolder(project))}</code>.</p>`}
          ${notes.length > FEW_NOTES ? `<button class="link" data-act="all-notes">${allNotes ? "Show fewer" : `See all ${notes.length} notes`}</button>` : ""}
        </section>
        <section class="card" aria-label="Maps">
          ${head("Maps", maps.length, `<button class="small" data-act="new-map">+ Map</button>`)}
          ${naming === "map" ? nameForm("Map name") : ""}
          ${maps.length ? `<ul class="project-files">${maps.map((m) => `<li><button data-map-file="${esc(m.path)}">${icon("project")}<span class="title">${esc(m.name)}</span><span class="muted">${esc(day(m.modified))}</span></button></li>`).join("")}</ul>` : `<p class="muted">No maps yet.</p>`}
        </section>
      </div>`
          : ""
      }
      <section aria-label="Papers">
        ${head("Papers", all.length, all.length ? `<button class="link" data-act="all">${all.length > papers.length ? `See all ${all.length}` : "Open in the library"}</button>` : "")}
        ${statuses.length > 1 ? `<div class="chips">${statuses.map((s) => `<button class="chip" data-read="${s.read}" title="Show these papers in the library">${esc(s.meaning)} <b>${s.n}</b></button>`).join("")}</div>` : ""}
        ${papers.length ? `<ul class="queue">${papers.map(paperHtml).join("")}</ul>` : `<p class="muted">No papers yet. In the library, press Edit on a paper to put it in this project.</p>`}
      </section>
    </div>`;
  if (html === drawn) return;
  drawn = html;
  // Keep a name being typed.
  const typing = $("project").querySelector<HTMLInputElement>("form input");
  const typed = typing?.value;
  const focused = !!typing && typing === document.activeElement;
  $("project").innerHTML = html;
  const input = $("project").querySelector<HTMLInputElement>("form input");
  if (input && typed) input.value = typed;
  if (focused) input?.focus();
}

async function create(typed: string): Promise<void> {
  const project = app.openProject;
  const name = cleanName(typed);
  if (!project || !naming) return;
  if (!name) {
    problem = "Give it a name.";
    return render();
  }
  const kind = naming;
  naming = null;
  problem = "";
  render();
  if (kind === "note") return openNew(`${projectFolder(project)}/${name}.md`);
  await (await import("../maps")).openMap(mapPath(project, name), { create: true });
}

async function onClick(e: Event): Promise<void> {
  const project = app.openProject;
  const b = (e.target as HTMLElement).closest<HTMLElement>("[data-act], [data-note-file], [data-map-file], [data-read]");
  if (!b || project === null) return;
  const { act, noteFile, mapFile, read } = b.dataset;
  if (noteFile) return openFound(noteFile);
  if (mapFile) return (await import("../maps")).openMap(mapFile);
  if (read !== undefined) return showPapers({ project, read: Number(read) });
  if (act === "all") return showPapers({ project });
  if (act === "all-notes") {
    allNotes = !allNotes;
    return render();
  }
  if (act === "new-note" || act === "new-map") {
    const kind = act === "new-note" ? "note" : "map";
    naming = naming === kind ? null : kind;
    problem = "";
    // What was typed for the other isn't for this one.
    $("project").querySelector("form")?.remove();
    drawn = "";
    render();
    return $("project").querySelector<HTMLElement>("form input")?.focus();
  }
  const a = papers[Number(b.closest<HTMLElement>("[data-n]")?.dataset.n)];
  if (!a) return;
  if (act === "open" || !online()) await (await import("../reader")).openPaper(a);
  else await (await import("../notepopup")).openNotePopup(a);
}
