// "Search everything": titles, highlights, notes, dailies, drawings, maps, reviews and the PDFs of Scratch, in one list.
// It opens from the button at the top, or with ⌘K (Ctrl+K on Windows). The library's own search box only lists papers.

import { isMarkup } from "../annotations";
import { $, app, esc, lib, online } from "../app";
import { citeLabel } from "../cite";
import { normTitle, type Article, type Highlight, type Review } from "../db";
import { listTexts } from "../mapindex";
import { body, loadNote, noteIndex, parseAnnotations } from "../notes";
import { allDrawings, dailies, dailyFiles, excerpt, freeNotes, hasWords, nameOf, searchPages, wordsOf } from "../pages";
import { asPaper } from "../reviewfiles";
import { topicOf } from "../scratch";
import { shortVenue } from "../venues";
import { allTopics, itemsOf, openItem as openPdf, paperOf, titleOf } from "./inbox";
import { open as suggested } from "../suggestions";
import { showSuggestion } from "./suggestions";
import { scratchText } from "../scratchnotes";
import { closeDrawer, allMaps, go } from "./nav";
import { dayText } from "../dailynote";
import { searchDailies } from "../dailysearch";
import { openFound } from "./writing";

type Kind = "papers" | "highlights" | "papernotes" | "notes" | "dailies" | "maps" | "reviews" | "scratch" | "suggestions";
const KINDS: Record<Kind, string> = {
  papers: "Papers",
  highlights: "Highlights",
  papernotes: "Notes on papers",
  notes: "Notes",
  dailies: "Dailies",
  maps: "Maps",
  reviews: "Reviews",
  scratch: "Scratch",
  suggestions: "Suggestions",
};
/** How many of each kind are shown with the others, and alone. */
const FEW = 4;
const MANY = 60;
/** Papers are ranked among this many. */
const RANKED = 300;

interface Found {
  title: string;
  /** Where it is, or whose. */
  from?: string;
  text?: string;
  open: () => unknown;
}
interface Group {
  kind: Kind;
  found: Found[];
  total: number;
}

const dialog = document.createElement("dialog");
dialog.id = "search";
dialog.setAttribute("aria-label", "Search everything");
dialog.innerHTML = `
  <div class="search-head"><input type="search" placeholder="Search titles, notes, highlights, maps…" aria-label="Search everything" autocomplete="off" spellcheck="false" />
    <button class="ghost small" data-close aria-label="Close">✕</button></div>
  <div class="search-kinds chips" role="group" aria-label="What to show"></div>
  <div class="search-found"></div>
  <p class="muted small" role="status"></p>`;

const part = <T extends HTMLElement = HTMLElement>(sel: string) => dialog.querySelector<T>(sel)!;
const input = () => part<HTMLInputElement>("input");
const mac = /Mac|iP(hone|ad|od)/.test(navigator.platform);

let only: Kind | null = null;
let timer: number | undefined;
/** What the buttons on screen open. */
let shown: Found[] = [];
/** Texts that are only read when searching. */
let mapTexts = new Map<string, string[]>();
const reviewTexts = new Map<string, string>();

export function initSearch(): void {
  document.body.append(dialog);
  $("search-btn").onclick = () => {
    closeDrawer();
    openSearch();
  };
  $("search-btn").querySelector("kbd")!.textContent = mac ? "⌘K" : "Ctrl K";
  document.addEventListener("keydown", (e) => {
    // On a Mac, Ctrl+K cuts the end of a line.
    if (e.key.toLowerCase() !== "k" || e.shiftKey || e.altKey || !(mac ? e.metaKey && !e.ctrlKey : e.ctrlKey)) return;
    if ($("library").hidden) return;
    e.preventDefault();
    if (dialog.open) input().select();
    else openSearch();
  });
  input().oninput = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(render, 150);
  };
  dialog.addEventListener("click", onClick);
  dialog.addEventListener("keydown", onKey);
  dialog.addEventListener("pointerdown", (e) => {
    if (e.target === dialog) dialog.close();
  });
}

function openSearch(): void {
  if (dialog.open) return;
  only = null;
  dialog.showModal();
  input().focus();
  input().select();
  render();
  void readRest();
}

/** Read the maps and the reviews that changed, then search in them too. */
async function readRest(): Promise<void> {
  if (!online()) return;
  const say = part("[role=status]");
  say.textContent = "Reading maps and reviews…";
  const reviews = lib().reviews();
  const readReviews = async () => {
    for (const r of reviews) {
      const note = await loadNote(asPaper(r)).catch(() => null);
      if (note && (note.eTag || note.pending)) reviewTexts.set(r.id, body(note.text).replace(/^---\n[\s\S]*?\n---\n/, ""));
      else reviewTexts.delete(r.id);
    }
  };
  const [maps] = await Promise.all([listTexts(allMaps()), readReviews()]);
  mapTexts = maps;
  say.textContent = "";
  // Not under the hands of someone going through the results.
  if (dialog.open && !dialog.querySelector(".search-found :focus")) render();
}

// ---------- Searching ----------

const venueYear = (a: { venue: string | null; year: number | null }) => [shortVenue(a.venue), a.year].filter(Boolean).join(" ");
const paperNote = async (a: Article) => (await import("../notepopup")).openNotePopup(a);
async function read(a: Article, at?: Highlight): Promise<void> {
  closeDialogs();
  await (await import("../reader")).openPaper(a, { at });
}

function papers(query: string, words: string[]): Group {
  const { papers: all, total } = lib().find({ text: query, own: true, limit: RANKED });
  const phrase = words.join(" ");
  const rank = (a: Article) => {
    const t = a.title.toLowerCase();
    return t.startsWith(phrase) ? 0 : t.includes(phrase) || a.citekey.toLowerCase().includes(phrase) ? 1 : words.every((w) => t.includes(w)) ? 2 : 3;
  };
  const found = all
    .map((a, i) => ({ a, i, r: rank(a) }))
    .sort((x, y) => x.r - y.r || x.i - y.i)
    .map(({ a }) => ({ title: a.title, from: [a.authors, venueYear(a)].filter(Boolean).join(" · "), open: () => (online() ? paperNote(a) : showInLibrary(a.title)) }));
  return { kind: "papers", found, total };
}

const inScratch = () => ["", ...allTopics()].flatMap(itemsOf).filter((i) => i.file.path);

function highlights(words: string[], reviews: Review[]): Group {
  const found: Found[] = [];
  const known = new Set<string>();
  const papersToReview = reviews.map(asPaper);
  const waiting = online() ? inScratch() : [];
  const squash = (s: string) => s.replace(/\s+/g, " ").trim();
  /** Notes typed on the page are found by their own text; the rest by the passage. */
  const told = (h: Pick<Highlight, "type" | "text" | "comment">) =>
    isMarkup(h) ? { title: excerpt(h.text, words), text: h.comment && excerpt(h.comment, words) } : { title: excerpt(h.comment || "Handwriting", words), text: "" };
  const sign = (h: Pick<Highlight, "type" | "text" | "comment">) => squash(isMarkup(h) ? h.text : h.comment);
  for (const h of lib().findHighlights(words)) {
    const review = papersToReview.find((p) => p.citekey === h.citekey);
    const a = lib().get(h.citekey, h.title) ?? review;
    const pdf = a ? undefined : waiting.find((i) => paperOf(i).citekey === h.citekey);
    if (pdf) found.push({ ...told(h), from: `Scratch, p. ${h.page} · ${titleOf(pdf)}`, open: () => leave(() => openPdf(pdf, h)) });
    if (!a) continue;
    known.add(`${h.citekey} ${sign(h)}`);
    found.push({ ...told(h), from: `${citeLabel(a)}, p. ${h.page} · ${a.title}`, open: () => read(a, h) });
  }
  // Those made in other PDF apps are only in the notes.
  for (const [citekey, note] of noteIndex) {
    if (!note.includes("## Annotations") || !hasWords(note, words)) continue;
    const hits = parseAnnotations(note).items.filter((i) => hasWords(`${i.text} ${i.comment}`, words) && !known.has(`${citekey} ${sign(i)}`));
    const a = hits.length ? lib().byCitekey(citekey) : undefined;
    if (!a) continue;
    for (const i of hits) {
      const at = { id: "", citekey, title: a.title, page: i.page, rects: [], text: i.text, color: "", comment: i.comment, created: "", elsewhere: i.elsewhere };
      found.push({ ...told(i), from: `${citeLabel(a)}, p. ${i.page} · ${a.title}`, open: () => read(a, at) });
    }
  }
  return { kind: "highlights", found, total: found.length };
}

function paperNotes(words: string[]): Group {
  const found: Found[] = [];
  for (const [citekey, note] of noteIndex) {
    // The heading is the paper's title, which is found among the papers.
    const text = body(note).replace(/^---\n[\s\S]*?\n---\n/, "").replace(/^\s*# .*\n/, "");
    if (!hasWords(text, words)) continue;
    const a = lib().byCitekey(citekey);
    if (a) found.push({ title: a.title, from: [citeLabel(a), shortVenue(a.venue)].filter(Boolean).join(" · "), text: excerpt(text, words), open: () => paperNote(a) });
  }
  return { kind: "papernotes", found, total: found.length };
}

function pages(kind: "notes" | "dailies", paths: string[], query: string): Group {
  if (kind === "dailies") {
    // By date too, as in Dailies.
    const days = searchDailies(query).map((h) => ({ title: dayText(h.day), from: h.path.slice(0, h.path.lastIndexOf("/")), text: h.snippet, open: () => leave(() => openFound(h.path)) }));
    return { kind, found: days, total: days.length };
  }
  const words = wordsOf(query);
  const hits = searchPages(paths, query);
  // Those with the words in their name first.
  const named = hits.filter((h) => hasWords(nameOf(h.path), words));
  const found = [...new Set([...named, ...hits])].map((h) => {
    const at = h.path.lastIndexOf("/");
    return { title: nameOf(h.path).replace(/\.excalidraw$/i, ""), from: h.path.slice(0, at), text: h.snippet, open: () => leave(() => openFound(h.path)) };
  });
  return { kind, found, total: found.length };
}

function maps(words: string[]): Group {
  const found = allMaps().flatMap((m): Found[] => {
    const cards = (mapTexts.get(m.path) ?? []).filter((t) => hasWords(t, words));
    if (!cards.length && !hasWords(`${m.folder} ${m.name}`, words)) return [];
    const more = cards.length > 1 ? ` (and ${cards.length - 1} more card${cards.length === 2 ? "" : "s"})` : "";
    return [{ title: m.name, from: m.folder || "No project", text: cards.length ? excerpt(cards[0], words) + more : "", open: () => leave(async () => (await import("../maps")).openMap(m.path)) }];
  });
  return { kind: "maps", found, total: found.length };
}

function reviewsWith(words: string[], reviews: Review[]): Group {
  const found = reviews
    .filter((r) => hasWords(`${r.title} ${r.number} ${r.venue} ${r.year} ${reviewTexts.get(r.id) ?? ""}`, words))
    .map((r) => {
      const text = reviewTexts.get(r.id) ?? "";
      return { title: r.title, from: [venueYear(r), r.number && `paper ${r.number}`].filter(Boolean).join(" · "), text: hasWords(text, words) ? excerpt(text, words) : "", open: () => read(asPaper(r)) };
    });
  return { kind: "reviews", found, total: found.length };
}

function scratch(words: string[]): Group {
  const found = inScratch()
    .map((i) => ({ i, topic: topicOf(i.file.path), note: scratchText(i.file.path) }))
    .filter(({ i, topic, note }) => hasWords(`${topic} ${i.file.name} ${titleOf(i)} ${note}`, words))
    .map(({ i, topic, note }) => ({
      title: titleOf(i),
      from: topic || "Not in a topic",
      text: hasWords(note, words) ? excerpt(note, words) : i.chosen?.title ? i.file.name : "",
      open: () => leave(() => openPdf(i)),
    }));
  return { kind: "scratch", found, total: found.length };
}

/** Papers that aren't in the library: those that are, are among the papers. */
function suggestions(words: string[]): Group {
  const found = suggested()
    .filter((p) => hasWords(`${p.title} ${p.authors.join(" ")} ${p.venue} ${p.year} ${p.topic} ${p.why}`, words))
    .filter((p) => !lib().byNormTitle([normTitle(p.title)]).length)
    .map((p) => ({
      title: p.title,
      from: [p.topic, venueYear(p)].filter(Boolean).join(" · "),
      text: hasWords(p.why, words) ? excerpt(p.why, words) : "",
      open: () => leave(() => showSuggestion(p)),
    }));
  return { kind: "suggestions", found, total: found.length };
}

function search(query: string): Group[] {
  const words = wordsOf(query);
  const reviews = online() ? lib().reviews() : [];
  const days = new Set([...dailies()].sort((a, b) => b[0].localeCompare(a[0])).map(([, path]) => path));
  const groups = [papers(query, words), highlights(words, reviews)];
  if (online())
    groups.push(
      paperNotes(words),
      pages("notes", [...freeNotes(), ...allDrawings()], query),
      // The last day first, then what isn't a day.
      pages("dailies", [...new Set([...days, ...dailyFiles()])], query),
      maps(words),
      reviewsWith(words, reviews),
      scratch(words),
      suggestions(words),
    );
  return groups.filter((g) => g.total);
}

// ---------- The list ----------

/** The words searched, marked in a text. */
function marked(text: string, words: string[]): string {
  const any = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
  return text
    .split(any)
    .map((t, i) => (i % 2 ? `<mark>${esc(t)}</mark>` : esc(t)))
    .join("");
}

function render(): void {
  const query = input().value.trim();
  const words = wordsOf(query);
  const list = part(".search-found");
  shown = [];
  if (!words.length) {
    part(".search-kinds").innerHTML = "";
    list.innerHTML = `<p class="muted">Finds papers by title, author, venue, tag or citekey, and any text in your highlights, notes, dailies, drawings, maps and reviews. The text inside PDFs isn't searched.</p>`;
    return;
  }
  const groups = search(query);
  const alone = groups.find((g) => g.kind === only);
  part(".search-kinds").innerHTML =
    groups.length > 1
      ? `<button class="small ghost" data-kind="" aria-pressed="${!alone}">All</button>` +
        groups.map((g) => `<button class="small ghost" data-kind="${g.kind}" aria-pressed="${g === alone}">${KINDS[g.kind]} ${g.total.toLocaleString()}</button>`).join("")
      : "";
  const item = (f: Found) => {
    shown.push(f);
    return `<li><button data-n="${shown.length - 1}"><span class="title">${marked(f.title, words)}</span>${f.text ? `<span class="text">${marked(f.text, words)}</span>` : ""}${f.from ? `<span class="muted">${marked(f.from, words)}</span>` : ""}</button></li>`;
  };
  list.innerHTML =
    (alone ? [alone] : groups)
      .map((g) => {
        const some = g.found.slice(0, alone || groups.length === 1 ? MANY : FEW);
        const rest =
          g.total <= some.length
            ? ""
            : some.length < MANY && !alone && groups.length > 1
              ? `<button class="link" data-kind="${g.kind}">Show all ${g.total.toLocaleString()}</button>`
              : g.kind === "papers"
                ? `<button class="link" data-library>See them in the library</button>`
                : `<p class="muted small">Showing the first ${some.length} of ${g.total.toLocaleString()}. Add a word to find fewer.</p>`;
        return `<section><h3>${KINDS[g.kind]}</h3><ul>${some.map(item).join("")}</ul>${rest}</section>`;
      })
      .join("") || `<p class="muted">Nothing has ${words.length > 1 ? "all these words" : "this word"}.</p>`;
  list.scrollTop = 0;
}

// ---------- Opening ----------

const closeDialogs = () => document.querySelectorAll<HTMLDialogElement>("dialog[open]").forEach((d) => d.querySelector<HTMLElement>("[data-close], .panel-close")?.click());

/** Close what covers the page something is about to open on. */
function leave(open: () => unknown): unknown {
  closeDialogs();
  // A PDF of Scratch. A paper stays open in its tab.
  if (!$("viewer").hidden && $("viewer").classList.contains("preview")) $("viewer-close").click();
  if (!$("screen").hidden) $("screen-close").click();
  return open();
}

function showInLibrary(text: string): void {
  leave(() => {
    go("library");
    $<HTMLInputElement>("q").value = text;
    app.refresh();
  });
}

function onClick(e: Event): void {
  const el = (e.target as HTMLElement).closest<HTMLElement>("[data-n], [data-kind], [data-library], [data-close]");
  if (!el) return;
  if (el.dataset.close !== undefined) return dialog.close();
  if (el.dataset.kind !== undefined) {
    only = (el.dataset.kind || null) as Kind | null;
    render();
    return input().focus();
  }
  if (el.dataset.library === undefined) return openItem(shown[Number(el.dataset.n)]);
  dialog.close();
  showInLibrary(input().value.trim());
}

function openItem(f: Found | undefined): void {
  if (!f) return;
  dialog.close();
  void Promise.resolve(f.open()).catch((err: Error) => alert(`Could not open it: ${err.message}`));
}

/** Arrows go through the results; Enter in the field opens the first one. */
function onKey(e: KeyboardEvent): void {
  if (e.isComposing) return;
  const buttons = [...dialog.querySelectorAll<HTMLElement>("[data-n]")];
  const at = buttons.indexOf(document.activeElement as HTMLElement);
  if (e.key === "Enter" && document.activeElement === input()) {
    e.preventDefault();
    window.clearTimeout(timer);
    render();
    return openItem(shown[0]);
  }
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  e.preventDefault();
  const next = at + (e.key === "ArrowDown" ? 1 : -1);
  if (next < 0) input().focus();
  else buttons[Math.min(next, buttons.length - 1)]?.focus();
}
