// The list of venues: rename, merge and add them. Short names name the PDF folders.

import { $, app, commit, esc, lib, openPanel } from "../app";
import { isAcronym } from "../venues";
import { filters } from "./sidebar";

const SHOWN = 200;

// The suggestions of every venue field, filled when one gets the focus. The long names are searched too.
document.addEventListener("focusin", (e) => {
  if ((e.target as HTMLElement).getAttribute?.("list") !== "venue-list") return;
  $("venue-list").innerHTML = lib()
    .venueList()
    .map((v) => `<option value="${esc(v.short)}">${esc(v.name)}</option>`)
    .join("");
});

export function openVenues(): void {
  $("venues").innerHTML = `
    <h2>Venues</h2>
    <p class="muted">The short name is shown in the library and names the PDF folder. Give two venues the same short name to merge them.</p>
    <form id="venue-add" class="venue-row">
      <input name="short" aria-label="Short name" placeholder="Short name" required />
      <input name="name" aria-label="Long name" placeholder="Long name" />
      <button class="small">Add</button>
    </form>
    <p class="muted" id="venue-msg" role="status"></p>
    <input id="venue-q" type="search" placeholder="Search venues…" aria-label="Search venues" />
    <div id="venue-rows"></div>`;
  openPanel("venues");
  $("venue-q").oninput = renderRows;
  $<HTMLFormElement>("venue-add").onsubmit = async (e) => {
    e.preventDefault();
    const form = e.target as HTMLFormElement;
    if (await save(form)) form.reset();
  };
  renderRows();
}

function renderRows(): void {
  const q = $<HTMLInputElement>("venue-q").value.trim().toLowerCase();
  const list = lib()
    .venueList()
    .filter((v) => !q || v.short.toLowerCase().includes(q) || v.name.toLowerCase().includes(q));
  $("venue-rows").innerHTML =
    list
      .slice(0, SHOWN)
      .map(
        (v) => `<form class="venue-row" data-was="${esc(v.short)}">
          <input name="short" aria-label="Short name" value="${esc(v.short)}" required />
          <input name="name" aria-label="Long name" value="${esc(v.name)}" placeholder="Long name" />
          <button class="small" disabled>Save</button>
          <span class="muted small">${v.count ? `${v.count.toLocaleString()} paper${v.count === 1 ? "" : "s"}` : "no papers"}</span>
        </form>`,
      )
      .join("") + (list.length > SHOWN ? `<p class="muted">…and ${list.length - SHOWN} more. Search to find them.</p>` : "");
  for (const form of $("venue-rows").querySelectorAll("form")) {
    form.oninput = () => (form.querySelector("button")!.disabled = false);
    form.onsubmit = (e) => {
      e.preventDefault();
      void save(form, form.dataset.was).then((ok) => ok && renderRows());
    };
  }
}

/** Save, and show what happened even when the row is far down the list. */
async function save(form: HTMLFormElement, was?: string): Promise<boolean> {
  const ok = await store(form, was);
  $("venue-msg").scrollIntoView({ block: "center" });
  return ok;
}

async function store(form: HTMLFormElement, was?: string): Promise<boolean> {
  const value = (n: string) => (form.elements.namedItem(n) as HTMLInputElement).value.trim();
  const msg = $("venue-msg");
  const short = value("short");
  let name = value("name");
  if (!isAcronym(short)) {
    msg.textContent = `"${short}" can't name a folder. Use a short name without spaces, dots or slashes.`;
    return false;
  }
  const other = lib().venueList().find((v) => v.short.toLowerCase() === short.toLowerCase() && v.short !== was);
  if (other && !was) {
    msg.textContent = `${other.short} is already in the list.`;
    return false;
  }
  // Only the capitals of its own name changed: not another venue.
  const merge = other && other.short.toLowerCase() !== was?.toLowerCase();
  if (merge) {
    if (!confirm(`${other.short} already exists. Merge ${was} into it? This can't be undone by renaming.`)) return false;
    name = other.name || name;
  }
  const moving = was && was !== short ? lib().venuePdfs(was) : 0;
  await commit({ kind: "venue", short: merge ? other.short : short, name, was });
  if (filters.venue === was && was) filters.venue = merge ? other.short : short;
  app.refresh();
  msg.textContent =
    `${merge ? `Merged ${was} into ${other.short}.` : was ? `Saved ${short}.` : `Added ${short}.`}` +
    (moving ? ` ${moving} PDF${moving === 1 ? " belongs" : "s belong"} in another folder now: run Tools > Organise PDFs to move ${moving === 1 ? "it" : "them"}. They still open in the meantime.` : "");
  return true;
}
