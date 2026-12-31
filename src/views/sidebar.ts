// Filters next to the list of papers: status, project, PDF, venue, year and tag.
// Clicking an entry filters the list; clicking it again clears that filter.

import { $, app, esc, lib } from "../app";
import type { Facet } from "../db";

export interface Filters {
  read: number | null;
  project: string | null;
  venue: string | null;
  year: number | null;
  tag: string | null;
  pdf: string | null;
}

export const filters: Filters = { read: null, project: null, venue: null, year: null, tag: null, pdf: null };

type Key = keyof Filters;

const LABELS: Record<Key, string> = { read: "Status", project: "Projects", pdf: "My PDF", venue: "Venues", year: "Years", tag: "Tags" };
const PDF_LABELS: Record<string, string> = {
  official: "Official version",
  arxiv: "arXiv copy",
  submission: "Preprint / submission",
  unknown: "Unknown source",
  tocheck: "To check",
  unchecked: "Not labelled",
  none: "No PDF",
};
const PDF_ORDER = Object.keys(PDF_LABELS);
/** How many entries a section shows before "Show all". */
const SHORT = 10;
const expanded = new Set<Key>();
let tagQuery = "";
let onChange: () => void = () => {};

export function initSidebar(changed: () => void): void {
  onChange = changed;
  const drawer = window.matchMedia("(max-width: 1250px)");
  $("filters-btn").onclick = () => document.body.classList.toggle(drawer.matches ? "sidebar-open" : "filters-hidden");
  $("sidebar").addEventListener("click", (e) => {
    if ((e.target as HTMLElement).closest("[data-done]")) {
      document.body.classList.remove("sidebar-open");
      return;
    }
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-k]");
    if (!el) return;
    const key = el.dataset.k as Key;
    if (el.dataset.more !== undefined) {
      expanded.has(key) ? expanded.delete(key) : expanded.add(key);
      renderSidebar();
      return;
    }
    toggle(key, el.dataset.v!);
  });
  $("active-filters").addEventListener("click", (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>("[data-k]");
    if (el) toggle(el.dataset.k as Key, null);
  });
}

/** Show the papers that match these filters only, in the library. */
export function showPapers(wanted: Partial<Filters>): void {
  app.showTopic(null);
  Object.assign(filters, { read: null, project: null, venue: null, year: null, tag: null, pdf: null }, wanted);
  $<HTMLInputElement>("q").value = "";
  renderSidebar();
  onChange();
  window.scrollTo({ top: 0 });
}

function toggle(key: Key, raw: string | null) {
  const value = raw === null ? null : key === "read" || key === "year" ? Number(raw) : raw;
  (filters as any)[key] = filters[key] === value ? null : value;
  document.body.classList.remove("sidebar-open");
  renderSidebar();
  onChange();
}

function section(key: Key, items: Facet[], label: (f: Facet) => string = (f) => f.value): string {
  if (!items.length) return "";
  const all = expanded.has(key) || items.length <= SHORT + 2;
  const shown = all ? items : items.slice(0, SHORT);
  const current = filters[key] === null ? null : String(filters[key]);
  return `
    <h3>${LABELS[key]}</h3>
    ${key === "tag" ? `<input id="tag-filter" placeholder="Find a tag…" value="${esc(tagQuery)}" />` : ""}
    <ul>${shown
      .map(
        (f) => `<li><button data-k="${key}" data-v="${esc(f.value)}" class="${current === f.value ? "on" : ""}">
          <span>${esc(label(f))}</span><span class="n">${f.count.toLocaleString()}</span></button></li>`,
      )
      .join("")}</ul>
    ${items.length > shown.length || expanded.has(key) && items.length > SHORT + 2
      ? `<button class="more" data-k="${key}" data-more>${all ? "Show fewer" : `Show all ${items.length}`}</button>`
      : ""}`;
}

export function renderSidebar(): void {
  app.navChanged();
  const l = lib();
  const statuses = l.statuses().map((s) => ({ value: String(s.read), count: s.count, meaning: s.meaning }));
  const meaning = new Map(statuses.map((s) => [s.value, s.meaning]));
  const tags = l.tagCounts().filter((t) => t.value.toLowerCase().includes(tagQuery.toLowerCase()));

  $("sidebar").innerHTML =
    `<button class="done" data-done>Show papers</button>` +
    section("read", statuses, (f) => meaning.get(f.value) ?? f.value) +
    section("project", l.projects().map((p) => ({ value: p.name, count: p.count }))) +
    section(
      "pdf",
      l.pdfSources().sort((a, b) => PDF_ORDER.indexOf(a.value) - PDF_ORDER.indexOf(b.value)),
      (f) => PDF_LABELS[f.value] ?? f.value,
    ) +
    section("venue", l.venues()) +
    section("year", l.years()) +
    section("tag", tags);

  const tagInput = document.getElementById("tag-filter") as HTMLInputElement | null;
  if (tagInput) {
    tagInput.oninput = () => {
      tagQuery = tagInput.value;
      expanded.add("tag");
      renderSidebar();
      const again = document.getElementById("tag-filter") as HTMLInputElement;
      again.focus();
      again.setSelectionRange(again.value.length, again.value.length);
    };
  }

  // Active filters, shown above the list with a × to clear each.
  $("active-filters").innerHTML = (Object.keys(filters) as Key[])
    .filter((k) => filters[k] !== null)
    .map((k) => {
      const v = String(filters[k]);
      const text = k === "read" ? meaning.get(v) ?? v : k === "pdf" ? PDF_LABELS[v] ?? v : v;
      return `<button class="chip on" data-k="${k}">${LABELS[k]}: ${esc(text)} ✕</button>`;
    })
    .join("");
}
