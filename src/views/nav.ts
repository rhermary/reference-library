// Main sidebar: Today, Library, Scratch (with the topics of _Scratch), Dailies, Notes and Reviews and dates, then the
// projects, each with its mind maps under it, and the tools and settings at the bottom.
// On a phone the main pages are also tabs at the bottom of the screen.

import { $, app, commit, esc, lib, online } from "../app";
import { lastMapKey, listMaps, mapFile, mapPath, sameFolder, type ListedMap, type MapFile } from "../mapfiles";
import { icon, type IconName } from "../icons";
import { addTopic, allTopics, itemsOf, waiting } from "./inbox";
import { filters, setProject } from "./sidebar";

const HIDDEN_KEY = "reference-library:nav-hidden";
const FOLDED_KEY = "reference-library:nav-folded";
/** Scratch ("") and the projects whose topics or maps are folded away. */
const folded = new Set<string>(JSON.parse(localStorage.getItem(FOLDED_KEY) ?? "[]") as string[]);

function fold(name: string, on: boolean): void {
  on ? folded.add(name) : folded.delete(name);
  localStorage.setItem(FOLDED_KEY, JSON.stringify([...folded]));
}

const drawer = window.matchMedia("(max-width: 900px)");
/** An open map needs the width, so the sidebar slides over it on more screens. */
const mapDrawer = window.matchMedia("(max-width: 1400px)");
const slides = () => drawer.matches || (app.openMapPath !== null && mapDrawer.matches);

let maps: ListedMap[] = [];
/** The project whose "new map" field is open, "" for a map without project. */
let addingTo: string | null = null;
let addingProject = false;
let addingTopic = false;

export function initNav(): void {
  document.body.classList.toggle("nav-hidden", localStorage.getItem(HIDDEN_KEY) === "1");
  document.querySelectorAll<HTMLElement>(".nav-toggle").forEach((b) => (b.onclick = toggleNav));
  $("nav-backdrop").onclick = closeDrawer;
  $("nav").addEventListener("click", onClick);
  $("project-maps").addEventListener("click", onClick);
  $("maps-tabs").addEventListener("click", onClick);
  $("map-list-btn").addEventListener("click", onClick);
  $("nav").addEventListener("submit", (e) => {
    e.preventDefault();
    void onSubmit(e.target as HTMLFormElement);
  });
  $("dates-tabs").addEventListener("click", onClick);
  $("tabs").addEventListener("click", onClick);
  app.navChanged = renderNav;
  app.mapsChanged = loadMaps;
}

function toggleNav() {
  if (slides()) document.body.classList.toggle("nav-open");
  else {
    const hidden = document.body.classList.toggle("nav-hidden");
    localStorage.setItem(HIDDEN_KEY, hidden ? "1" : "0");
  }
}

export function closeDrawer(): void {
  document.body.classList.remove("nav-open");
}

export const allMaps = (): ListedMap[] => maps;
const mapsOf = (project: string) => maps.filter((m) => sameFolder(m.folder, project));

export type Page = "today" | "library" | "inbox" | "dailies" | "notes" | "reviews" | "calendar";

/** Show one of the main pages, in place of whatever is open. */
export function go(page: Page): void {
  void app.closeMap();
  closeDrawer();
  if (page === "inbox") return app.showTopic("");
  if (page === "reviews") return app.showReviews(true);
  app.showTopic(null);
  if (page === "today") app.showToday(true);
  if (page === "calendar") app.showCalendar(true);
  if (page === "dailies" || page === "notes") app.showWriting(page);
  if (page === "library") {
    setProject(null);
    window.scrollTo({ top: 0 });
  }
}

/** Read the list of maps from OneDrive. */
export async function loadMaps(): Promise<void> {
  if (!online()) return;
  try {
    maps = await listMaps();
  } catch {
    return; // keep the list we have
  }
  renderNav();
}

function onClick(e: Event) {
  const el = (e.target as HTMLElement).closest<HTMLElement>("[data-go], [data-projects], [data-project], [data-map], [data-new-map], [data-new-project], [data-topic], [data-new-topic], [data-fold]");
  if (!el) return;
  if (el.dataset.fold !== undefined) {
    const name = el.dataset.fold;
    fold(name, !folded.has(name));
    renderNav();
    // It was drawn again.
    [...$("nav-tree").querySelectorAll<HTMLElement>("[data-fold]")].find((b) => b.dataset.fold === name)?.focus();
    return;
  }
  const { project, map, newMap, topic } = el.dataset;
  if (el.dataset.newTopic !== undefined) {
    addingTopic = !addingTopic;
    addingProject = false;
    addingTo = null;
    renderNav();
    $("nav").querySelector<HTMLInputElement>("form input")?.focus();
    return;
  }
  addingTopic = false;
  if (el.dataset.go) return go(el.dataset.go as Page);
  if (el.dataset.projects !== undefined) {
    void app.closeMap();
    document.body.classList.add("nav-open");
    $("nav-tree").querySelector("#nav-projects")?.scrollIntoView({ block: "start" });
    return;
  }
  if (topic !== undefined) {
    void app.closeMap();
    closeDrawer();
    app.showTopic(topic);
    return;
  }
  if (map !== undefined) {
    void openMap(map);
  } else if (newMap !== undefined) {
    addingTo = addingTo === newMap ? null : newMap;
    addingProject = false;
    if (slides()) document.body.classList.add("nav-open");
    else document.body.classList.remove("nav-hidden");
    renderNav();
    $("nav").querySelector<HTMLInputElement>("form input")?.focus();
  } else if (el.dataset.newProject !== undefined) {
    addingProject = !addingProject;
    addingTo = null;
    renderNav();
    $("nav").querySelector<HTMLInputElement>("form input")?.focus();
  } else {
    // A project opens on its map, the one it was left at. Its papers are one click further.
    const mine = online() && el.dataset.list === undefined ? mapsOf(project!) : [];
    const last = localStorage.getItem(lastMapKey(project!));
    if (mine.length) return void openMap((mine.find((m) => m.path === last) ?? mine[0]).path);
    void app.closeMap();
    closeDrawer();
    app.showTopic(null);
    setProject(project!);
    window.scrollTo({ top: 0 });
  }
}

async function onSubmit(form: HTMLFormElement) {
  const name = form.querySelector("input")!.value.trim();
  if (!name) return;
  if (form.dataset.form === "topic") {
    addingTopic = false;
    try {
      const topic = await addTopic(name);
      fold("", false);
      void app.closeMap();
      closeDrawer();
      app.showTopic(topic);
    } catch (err) {
      alert(`The topic wasn't created: ${(err as Error).message}`);
      renderNav();
    }
  } else if (form.dataset.form === "project") {
    addingProject = false;
    await commit({ kind: "project", name });
    void app.closeMap();
    closeDrawer();
    app.showTopic(null);
    setProject(name);
  } else {
    const project = addingTo;
    addingTo = null;
    if (project) fold(project, false);
    await openMap(mapPath(project, name), true);
  }
}

async function openMap(path: string, create = false) {
  closeDrawer();
  const m = await import("../maps");
  await m.openMap(path, { create });
}

const mapButton = (m: MapFile, label = m.name) =>
  `<li><button data-map="${esc(m.path)}" class="map ${app.openMapPath === m.path ? "on" : ""}"><span>${esc(label)}</span></button></li>`;

const pageButton = (page: Page, on: boolean, name: IconName, label: string, count = "", extra = "") =>
  `<button data-go="${page}" ${extra} class="page ${on ? "on" : ""}" ${on ? 'aria-current="page"' : ""}>${icon(name)}<span>${label}</span><span class="n">${count}</span></button>`;

/** The arrow that folds what is under a name away. Without anything there, only its room. */
const foldButton = (name: string, label: string, any: boolean) =>
  any
    ? `<button class="plus fold" data-fold="${esc(name)}" aria-expanded="${!folded.has(name)}" title="${folded.has(name) ? "Show" : "Hide"} ${esc(label)}" aria-label="${esc(label)}"></button>`
    : `<span class="fold"></span>`;

const nameForm = (kind: string, placeholder: string) =>
  `<form data-form="${kind}" class="row"><input placeholder="${placeholder}" aria-label="${placeholder}" required /><button class="small">Create</button></form>`;

export function renderNav(): void {
  if ($("library").hidden) return;
  const projects = lib().projects();
  /** Something else than the list of papers is shown. */
  const elsewhere = app.openToday || app.openTopic !== null || app.openReviews || app.calendarOpen || app.openWriting !== null;
  const onMap = app.openMapPath !== null || elsewhere;
  const page: Page | null = app.openMapPath !== null ? null : app.openWriting ?? (app.openToday ? "today" : app.openTopic === "" ? "inbox" : app.openReviews ? "reviews" : app.calendarOpen ? "calendar" : !elsewhere && !filters.project ? "library" : null);
  const loose = maps.filter((m) => !projects.some((p) => sameFolder(m.folder, p.name)));
  const canMap = online();
  document.body.classList.toggle("on-map", app.openMapPath !== null);
  const toReview = canMap ? lib().reviews().filter((r) => r.status !== "submitted").length : 0;
  // Keep a name being typed when the sidebar is drawn again.
  const typing = $("nav-tree").querySelector<HTMLInputElement>("form input");
  const typed = typing?.value ?? "";
  const focused = !!typing && typing === document.activeElement;
  const dates = page === "reviews" || page === "calendar";
  // With nothing to review, the calendar is what is left to see.
  const datesPage: Page = page === "calendar" || page === "reviews" ? page : toReview ? "reviews" : "calendar";
  $("nav-tree").innerHTML = `
    <ul>
      <li>${pageButton("today", page === "today", "today", "Today")}</li>
      <li>${pageButton("library", page === "library", "library", "Library", lib().total().toLocaleString())}</li>
      ${
        canMap
          ? `<li><div class="nav-row">${pageButton("inbox", page === "inbox", "inbox", "Scratch", String(waiting() || ""))}${foldButton("", "the topics of Scratch", allTopics().length > 0)}<button class="plus" data-new-topic title="New topic" aria-label="New topic">+</button></div>
        ${addingTopic ? nameForm("topic", "Topic name") : ""}
        <ul>${(folded.has("") ? [] : allTopics())
          .map(
            (t) => `<li><button data-topic="${esc(t)}" class="${app.openMapPath === null && app.openTopic === t ? "on" : ""}"><span>${esc(t)}</span><span class="n">${itemsOf(t).length}</span></button></li>`,
          )
          .join("")}</ul></li>`
          : ""
      }
      ${canMap ? `<li>${pageButton("dailies", page === "dailies", "dailies", "Dailies")}</li><li>${pageButton("notes", page === "notes", "notes", "Notes")}</li>` : ""}
      <li>${pageButton(datesPage, dates, "reviews", "Reviews and dates", String(toReview || ""), canMap ? "data-reviews" : "")}</li>
    </ul>
    <div class="nav-head" id="nav-projects"><h2>Projects</h2><button class="plus" data-new-project title="New project" aria-label="New project">+</button></div>
    ${addingProject ? nameForm("project", "Project name") : ""}
    <ul>
      ${projects
        .map(
          (p) => `<li>
        <div class="nav-row">
          <button data-project="${esc(p.name)}" class="project ${!onMap && filters.project === p.name ? "on" : ""}"><span>${esc(p.name)}</span><span class="n">${p.count.toLocaleString()}</span></button>
          ${canMap ? `${foldButton(p.name, `the maps of ${p.name}`, mapsOf(p.name).length > 0)}<button class="plus" data-new-map="${esc(p.name)}" title="New map in ${esc(p.name)}" aria-label="New map in ${esc(p.name)}">+</button>` : ""}
        </div>
        ${addingTo === p.name ? nameForm("map", "Map name") : ""}
        <ul>${folded.has(p.name) ? "" : mapsOf(p.name).map((m) => mapButton(m)).join("")}</ul>
      </li>`,
        )
        .join("")}
      ${
        canMap
          ? `<li><div class="nav-row"><span class="nav-label">Maps without a project</span><button class="plus" data-new-map="" title="New map" aria-label="New map without a project">+</button></div>
             ${addingTo === "" ? nameForm("map", "Map name") : ""}
             <ul>${loose.map((m) => mapButton(m, m.folder ? `${m.folder} / ${m.name}` : m.name)).join("")}</ul></li>`
          : ""
      }
    </ul>
    ${projects.length || addingProject ? "" : `<p class="muted small">No projects yet. Press + to create one.</p>`}`;

  $("dates-tabs").querySelectorAll<HTMLElement>("[data-go]").forEach((b) => {
    b.hidden = !canMap;
    b.setAttribute("aria-pressed", String(b.dataset.go === page));
  });
  $("library").classList.toggle("on-dates", dates);
  const tab = (attr: string, on: boolean, name: IconName, label: string) => `<button ${attr} ${on ? 'aria-current="page"' : ""}>${icon(name)}${label}</button>`;
  $("tabs").hidden = false;
  $("tabs").innerHTML =
    tab('data-go="today"', page === "today", "today", "Today") +
    tab('data-go="library"', page === "library", "library", "Library") +
    (canMap ? tab('data-go="dailies"', page === "dailies", "dailies", "Dailies") + tab('data-go="notes"', page === "notes", "notes", "Notes") : "") +
    tab("data-projects", app.openMapPath !== null || (!elsewhere && !!filters.project), "project", "Projects") +
    tab(`data-go="${datesPage}"`, dates, "reviews", "Reviews");

  const input = $("nav-tree").querySelector<HTMLInputElement>("form input");
  if (input && typed) input.value = typed;
  if (focused) input?.focus();

  // The heading over the list of papers.
  const mine = filters.project ? mapsOf(filters.project) : [];
  $("project-title").textContent = filters.project ?? "Library";
  $("project-maps").innerHTML =
    filters.project && canMap
      ? mine.map((m) => `<button class="small ghost map" data-map="${esc(m.path)}">${esc(m.name)}</button>`).join("") +
        `<button class="small ghost" data-new-map="${esc(filters.project)}">+ New map</button>`
      : "";

  // Over an open map: the other maps of its project.
  if (app.openMapPath === null) return;
  const open = mapFile(app.openMapPath);
  const of = projects.find((p) => sameFolder(open.folder, p.name));
  const beside: MapFile[] = of ? mapsOf(of.name) : [];
  // A new map isn't in the list yet.
  if (!beside.some((m) => m.path === open.path)) beside.push(open);
  $("maps-tabs").hidden = !of;
  $("maps-tabs").innerHTML =
    beside.map((m) => `<button class="small" data-map="${esc(m.path)}" ${m.path === open.path ? 'aria-current="page"' : ""}>${esc(m.name)}</button>`).join("") +
    (of ? `<button class="small" data-new-map="${esc(of.name)}">+ Map</button>` : "");
}
