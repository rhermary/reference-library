// "Add paper": paste a link, id or title, pick the right match, check the
// details, attach the PDF and save.

import { acronym, hasAcronym } from "../venues";
import { $, app, closePanel, commit, esc, lib, online, openPanel, readFile, showPanel, today } from "../app";
import { uniqueCitekey, makeCitekey } from "../citekey";
import { normTitle, splitList, type Article, type NewArticle } from "../db";
import { lookup, toBibtex, type Candidate } from "../lookup";
import { attachPdf, pdfPathFor } from "../pdf";
import { shortVenue } from "../venues";
import { openInbox, receive } from "./inbox";

let candidates: Candidate[] = [];

/** What the paper is added for: a PDF waiting in _Scratch, which the caller files once it is added, or a suggestion. */
interface Waiting {
  pdfName?: string;
  /** Skip the search: these are the details. */
  candidate?: Candidate;
}
let waiting: Waiting | undefined;

/** `onDone` gets the added paper, or the one already in the library when the user prefers that. */
export function openAdd(prefill = "", onDone?: (a: Article) => void, forPdf?: Waiting): void {
  waiting = forPdf;
  const el = $("add");
  el.innerHTML = `
    <h2>Add a paper</h2>
    <p class="muted">Paste a DBLP, arXiv or DOI link, an arXiv id, a DOI, or the title.</p>
    ${
      online() && !onDone
        ? `<p class="muted">Have the PDF? Drop it anywhere in the app, and its paper is found for you. <button type="button" class="link" id="add-pdfs">Choose PDFs</button></p>`
        : ""
    }
    <form id="add-find" class="row">
      <input id="add-q" placeholder="https://arxiv.org/abs/2312.00752 or a title" value="${esc(prefill)}" />
      <button>Find</button>
    </form>
    <p id="add-msg" class="muted"></p>
    <ul id="add-hits" class="hits"></ul>
    <div id="add-form"></div>
    <div class="row wrap panel-actions">
      <button id="add-submit" form="add-save" hidden>Add to library</button>
      <button type="button" class="ghost" id="add-bib" hidden>Copy BibTeX</button>
      <button type="button" class="ghost" id="add-manual">Enter details by hand</button>
      <button type="button" class="ghost" id="add-close">Close</button>
    </div>`;
  // Opens over the other panels, so an import or organise list is still there after.
  openPanel("add");
  document.getElementById("add-pdfs")?.addEventListener("click", () => {
    closePanel("add");
    void openInbox();
  });
  $("add-close").onclick = () => closePanel("add");
  $("add-manual").onclick = () =>
    renderForm({ title: "", authors: [], venue: "", year: new Date().getFullYear(), link: "", pdfLink: "", source: "dblp" }, onDone);
  $("add-find").onsubmit = async (e) => {
    e.preventDefault();
    await find(($("add-q") as HTMLInputElement).value, onDone);
  };
  if (forPdf?.candidate) renderForm(forPdf.candidate, onDone);
  else if (prefill) void find(prefill, onDone);
}

/** One row of buttons: those of the form while there is one, else the way to an empty form. */
function showFormButtons(on: boolean) {
  $("add-submit").hidden = $("add-bib").hidden = !on;
  $("add-manual").hidden = on;
  $("add-bib").textContent = "Copy BibTeX";
}

async function find(q: string, onDone?: (a: Article) => void) {
  const msg = $("add-msg");
  $("add-form").innerHTML = "";
  showFormButtons(false);
  msg.textContent = "Searching DBLP…";
  try {
    candidates = await lookup(q);
  } catch (err) {
    msg.textContent = `Search failed: ${(err as Error).message}. You can enter the details by hand.`;
    return;
  }
  msg.textContent = candidates.length ? "Pick the right one:" : "Nothing found. Try the exact title, or enter the details by hand.";
  const list = $("add-hits");
  list.innerHTML = candidates
    .map(
      (c, i) => `<li><button class="hit" data-i="${i}">
        <span class="title">${esc(c.title)}</span>
        <span class="meta">${esc(c.authors.slice(0, 4).join(", "))}${c.authors.length > 4 ? " et al." : ""} · ${esc(c.venue)} ${c.year}</span>
      </button></li>`,
    )
    .join("");
  list.querySelectorAll<HTMLButtonElement>("button.hit").forEach((b) => {
    b.onclick = () => {
      list.innerHTML = "";
      msg.textContent = "";
      renderForm(candidates[Number(b.dataset.i)], onDone);
    };
  });
}

function renderForm(c: Candidate, onDone?: (a: Article) => void) {
  const library = lib();
  const key = c.title && c.authors[0] ? uniqueCitekey(makeCitekey(c.authors[0], c.year, c.title), (k) => library.hasCitekey(k)) : "";
  const projects = library.projects();
  const statuses = library.statuses();

  $("add-form").innerHTML = `
    <form id="add-save">
      <label>Title<input name="title" required value="${esc(c.title)}" /></label>
      <label>Authors (comma-separated)<input name="authors" required value="${esc(c.authors.join(", "))}" /></label>
      <div class="row">
        <label class="grow">Venue<input name="venue" list="venue-list" value="${esc(c.venue)}" placeholder="CVPR, NeurIPS, arXiv…" /></label>
        <label>Year<input name="year" type="number" required value="${c.year || ""}" /></label>
      </div>
      <p class="muted" id="add-venue" hidden>I don't know the acronym of this venue. It names the PDF folder, so check it:
        <input id="add-acronym" size="12" /> <button type="button" class="ghost small" id="add-acronym-use">Use it as the venue</button></p>
      <label>Citekey<input name="citekey" required value="${esc(key)}" /></label>
      <label>Paper page<input name="link" value="${esc(c.link)}" /></label>
      <label>Online PDF<input name="pdfLink" value="${esc(c.pdfLink)}" /></label>
      <label>Tags (comma-separated)<input name="tags" list="tag-list" /></label>
      <fieldset><legend>Projects</legend>
        ${projects.map((p) => `<label class="check"><input type="checkbox" name="project" value="${esc(p.name)}" /> ${esc(p.name)}</label>`).join("")}
        <input name="newProject" placeholder="New project…" />
      </fieldset>
      <label>Status<select name="read">${statuses
        .map((s) => `<option value="${s.read}" ${s.read === -1 ? "selected" : ""}>${esc(s.meaning)}</option>`)
        .join("")}</select></label>
      ${
        waiting?.pdfName
          ? `<p class="muted">PDF: <code>${esc(waiting.pdfName)}</code></p><p class="muted" id="add-path"></p>`
          : online()
          ? `<label class="file">PDF (optional)<input name="pdf" type="file" accept="application/pdf" /></label>
             <p class="muted" id="add-path"></p>`
          : `<p class="muted">PDFs can't be added when only a database file is open.</p>`
      }
      <div id="add-dupe"></div>
    </form>`;
  showFormButtons(true);

  const form = $("add-save") as HTMLFormElement;
  const val = (n: string) => (form.elements.namedItem(n) as HTMLInputElement).value.trim();

  // Regenerate the citekey when the details change, unless it was edited by hand.
  let keyEdited = false;
  (form.elements.namedItem("citekey") as HTMLInputElement).oninput = () => (keyEdited = true);
  const updateKey = () => {
    const authors = splitList(val("authors"));
    if (!keyEdited && authors[0] && val("title")) {
      (form.elements.namedItem("citekey") as HTMLInputElement).value = uniqueCitekey(
        makeCitekey(authors[0], val("year"), val("title")),
        (k) => library.hasCitekey(k),
      );
    }
    const path = $("add-path");
    if (path) path.textContent = `Saved as ${pdfPathFor({ citekey: val("citekey"), venue: val("venue"), year: Number(val("year")) })}`;
  };
  const venue = form.elements.namedItem("venue") as HTMLInputElement;
  const venueUnknown = () => venue.value.trim() !== "" && !hasAcronym(venue.value);
  const askAcronym = () => {
    $("add-venue").hidden = !venueUnknown();
    ($("add-acronym") as HTMLInputElement).value = acronym(venue.value);
  };
  venue.addEventListener("input", askAcronym);
  askAcronym();
  $("add-acronym-use").onclick = () => {
    venue.value = ($("add-acronym") as HTMLInputElement).value.trim();
    venue.dispatchEvent(new Event("input"));
  };
  for (const n of ["title", "authors", "year", "venue"]) (form.elements.namedItem(n) as HTMLInputElement).addEventListener("input", updateKey);
  updateKey();

  // The same title is already in the library: offer that paper instead, whatever was typed or found.
  let dupes: Article[] = [];
  const checkDupes = () => {
    dupes = library.byNormTitle([normTitle(val("title"))]);
    const d = dupes[0];
    $("add-submit").textContent = d ? "Add as a separate paper" : "Add to library";
    $("add-submit").classList.toggle("ghost", !!d);
    $("add-dupe").innerHTML = d
      ? `<div class="warn">Already in the library as <code>${esc(d.citekey)}</code> (${esc(shortVenue(d.venue))} ${d.year ?? ""}).
         <div class="row wrap"><button type="button" class="small" id="add-use">Use that one</button>
         <button type="button" class="ghost small" id="add-show">Show it</button></div></div>`
      : "";
    if (!d) return;
    $("add-show").onclick = () => {
      ($("q") as HTMLInputElement).value = d.citekey;
      showPanel(null);
      app.refresh();
    };
    $("add-use").onclick = () => void useExisting(d);
  };
  const useExisting = async (d: Article) => {
    const file = (form.elements.namedItem("pdf") as HTMLInputElement | null)?.files?.[0];
    closePanel("add");
    onDone?.(d);
    // The list of PDFs to add attaches it, or asks what to do when the paper has one already.
    if (file) await receive([file]);
    ($("q") as HTMLInputElement).value = d.citekey;
    app.refresh();
  };
  let dupeTimer: number | undefined;
  (form.elements.namedItem("title") as HTMLInputElement).addEventListener("input", () => {
    window.clearTimeout(dupeTimer);
    dupeTimer = window.setTimeout(checkDupes, 250);
  });
  checkDupes();

  $("add-bib").onclick = () => {
    void navigator.clipboard.writeText(
      toBibtex({ citekey: val("citekey"), title: val("title"), authors: splitList(val("authors")), venue: val("venue"), year: val("year"), link: val("link") }),
    );
    $("add-bib").textContent = "Copied";
  };

  form.onsubmit = async (e) => {
    e.preventDefault();
    const citekey = val("citekey");
    if (library.hasCitekey(citekey)) {
      alert(`${citekey} is already used. Citekeys must be unique: change it, e.g. to ${uniqueCitekey(citekey, (k) => library.hasCitekey(k))}.`);
      return;
    }
    if (venueUnknown()) {
      $("add-venue").scrollIntoView({ block: "center" });
      $("add-acronym").focus();
      return;
    }
    const article: NewArticle = {
      citekey,
      title: val("title"),
      authors: splitList(val("authors")),
      venue: val("venue"),
      year: Number(val("year")),
      link: val("link"),
      pdf_link: val("pdfLink"),
      tags: splitList(val("tags")),
      read: Number(val("read")),
    };
    const button = $("add-submit") as HTMLButtonElement;
    button.disabled = true;
    try {
      await commit({ kind: "add", article, date: today() });
      const chosen = [...form.querySelectorAll<HTMLInputElement>("input[name=project]:checked")].map((i) => i.value);
      if (val("newProject")) chosen.push(val("newProject"));
      for (const project of chosen) await commit({ kind: "assign", citekey, title: article.title, project, on: true });

      const file = (form.elements.namedItem("pdf") as HTMLInputElement | null)?.files?.[0];
      if (file) {
        button.textContent = "Uploading PDF…";
        await attachPdf({ citekey, title: article.title, venue: article.venue, year: article.year }, await readFile(file));
      }
      $("status").textContent = `Added ${citekey}.`;
      ($("q") as HTMLInputElement).value = citekey;
      closePanel("add");
      app.refresh();
      const added = lib().get(citekey, article.title);
      if (added) onDone?.(added);
    } catch (err) {
      button.disabled = false;
      button.textContent = "Add to library";
      alert(`Could not add the paper: ${(err as Error).message}`);
    }
  };
}
