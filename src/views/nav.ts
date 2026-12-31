// Main sidebar: projects first, each with its mind maps under it, then the maps
// that belong to no project, the topics of _Scratch, and the tools and settings at the bottom.

import { $, app, commit, esc, lib, online } from "../app";
import { listMaps, mapPath, sameFolder, type MapFile } from "../mapfiles";
import { addTopic, allTopics, itemsOf } from "./inbox";
import { filters, setProject } from "./sidebar";

const HIDDEN_KEY = "reference-library:nav-hidden";
const drawer = window.matchMedia("(max-width: 900px)");

let maps: MapFile[] = [];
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
  $("nav").addEventListener("submit", (e) => {
    e.preventDefault();
    void onSubmit(e.target as HTMLFormElement);
  });
  app.navChanged = renderNav;
  app.mapsChanged = loadMaps;
}

function toggleNav() {
  if (drawer.matches) document.body.classList.toggle("nav-open");
  else {
    const hidden = document.body.classList.toggle("nav-hidden");
    localStorage.setItem(HIDDEN_KEY, hidden ? "1" : "0");
  }
}

export function closeDrawer(): void {
  document.body.classList.remove("nav-open");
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
  const el = (e.target as HTMLElement).closest<HTMLElement>("[data-project], [data-map], [data-new-map], [data-new-project], [data-all], [data-topic], [data-new-topic], [data-reviews], [data-new-review], [data-calendar]");
  if (!el) return;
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
  if (el.dataset.calendar !== undefined) {
    void app.closeMap();
    closeDrawer();
    app.showTopic(null);
    app.showCalendar(true);
    return;
  }
  if (el.dataset.newReview !== undefined) {
    closeDrawer();
    void app.addReviews([]);
    return;
  }
  if (el.dataset.reviews !== undefined) {
    void app.closeMap();
    closeDrawer();
    app.showReviews(true);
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
    if (drawer.matches) document.body.classList.add("nav-open");
    else document.body.classList.remove("nav-hidden");
    renderNav();
    $("nav").querySelector<HTMLInputElement>("form input")?.focus();
  } else if (el.dataset.newProject !== undefined) {
    addingProject = !addingProject;
    addingTo = null;
    renderNav();
    $("nav").querySelector<HTMLInputElement>("form input")?.focus();
  } else {
    void app.closeMap();
    closeDrawer();
    app.showTopic(null);
    setProject(project ?? null);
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
    await openMap(mapPath(project, name), true);
  }
}

async function openMap(path: string, create = false) {
  closeDrawer();
  const m = await import("../maps");
  await m.openMap(path, create);
}

const mapButton = (m: MapFile, label = m.name) =>
  `<li><button data-map="${esc(m.path)}" class="map ${app.openMapPath === m.path ? "on" : ""}"><span>${esc(label)}</span></button></li>`;

const nameForm = (kind: string, placeholder: string) =>
  `<form data-form="${kind}" class="row"><input placeholder="${placeholder}" aria-label="${placeholder}" required /><button class="small">Create</button></form>`;

export function renderNav(): void {
  if ($("library").hidden) return;
  const projects = lib().projects();
  /** Something else than the list of papers is shown. */
  const onMap = app.openMapPath !== null || app.openTopic !== null || app.openReviews || app.calendarOpen;
  const loose = maps.filter((m) => !projects.some((p) => sameFolder(m.folder, p.name)));
  const canMap = online();
  const toReview = canMap ? lib().reviews().filter((r) => r.status !== "submitted").length : 0;
  // Keep a name being typed when the sidebar is drawn again.
  const typing = $("nav-tree").querySelector<HTMLInputElement>("form input");
  const typed = typing?.value ?? "";
  const focused = !!typing && typing === document.activeElement;
  $("nav-tree").innerHTML = `
    <div class="nav-head"><h2>Projects</h2><button class="plus" data-new-project title="New project" aria-label="New project">+</button></div>
    ${addingProject ? nameForm("project", "Project name") : ""}
    <ul>
      ${projects
        .map(
          (p) => `<li>
        <div class="nav-row">
          <button data-project="${esc(p.name)}" class="project ${!onMap && filters.project === p.name ? "on" : ""}"><span>${esc(p.name)}</span><span class="n">${p.count.toLocaleString()}</span></button>
          ${canMap ? `<button class="plus" data-new-map="${esc(p.name)}" title="New map in ${esc(p.name)}" aria-label="New map in ${esc(p.name)}">+</button>` : ""}
        </div>
        ${addingTo === p.name ? nameForm("map", "Map name") : ""}
        <ul>${maps.filter((m) => sameFolder(m.folder, p.name)).map((m) => mapButton(m)).join("")}</ul>
      </li>`,
        )
        .join("")}
    </ul>
    ${projects.length || addingProject ? "" : `<p class="muted small">No projects yet. Press + to create one.</p>`}
    ${
      canMap
        ? `<div class="nav-head"><h2>Other maps</h2><button class="plus" data-new-map="" title="New map" aria-label="New map without a project">+</button></div>
           ${addingTo === "" ? nameForm("map", "Map name") : ""}
           <ul>${loose.map((m) => mapButton(m, m.folder ? `${m.folder} / ${m.name}` : m.name)).join("")}</ul>`
        : ""
    }
    ${
      canMap
        ? `<div class="nav-head"><h2>Topics to explore</h2><button class="plus" data-new-topic title="New topic" aria-label="New topic">+</button></div>
           ${addingTopic ? nameForm("topic", "Topic name") : ""}
           <ul>${allTopics()
             .map(
               (t) => `<li><button data-topic="${esc(t)}" class="${app.openMapPath === null && app.openTopic === t ? "on" : ""}"><span>${esc(t)}</span><span class="n">${itemsOf(t).length}</span></button></li>`,
             )
             .join("")}</ul>`
        : ""
    }
    ${
      canMap
        ? `<div class="nav-head"><h2>Reviewing</h2><button class="plus" data-new-review title="Add papers to review" aria-label="Add papers to review">+</button></div>
           <ul><li><button data-reviews class="${app.openMapPath === null && app.openReviews ? "on" : ""}"><span>Papers to review</span><span class="n">${toReview || ""}</span></button></li></ul>`
        : ""
    }
    <div class="nav-head"><h2>Library</h2></div>
    <ul><li><button data-all class="${!onMap && !filters.project ? "on" : ""}"><span>All papers</span><span class="n">${lib().total().toLocaleString()}</span></button></li>
      <li><button data-calendar class="${app.openMapPath === null && app.calendarOpen ? "on" : ""}"><span>Calendar</span></button></li></ul>`;

  const input = $("nav-tree").querySelector<HTMLInputElement>("form input");
  if (input && typed) input.value = typed;
  if (focused) input?.focus();

  // The heading over the list of papers.
  const mine = maps.filter((m) => filters.project && sameFolder(m.folder, filters.project));
  $("project-title").textContent = filters.project ?? "All papers";
  $("project-maps").innerHTML =
    filters.project && canMap
      ? mine.map((m) => `<button class="small ghost map" data-map="${esc(m.path)}">${esc(m.name)}</button>`).join("") +
        `<button class="small ghost" data-new-map="${esc(filters.project)}">+ New map</button>`
      : "";
}
