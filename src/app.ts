// Shared app state and small DOM helpers used by every view.

import type { Change, Library } from "./db";
import type { Settings } from "./settings";
import type { Store } from "./store";

export const app = {
  settings: null as unknown as Settings,
  store: null as Store | null,
  localLibrary: null as Library | null,
  /** Re-render the library list (set by main). */
  refresh: () => {},
  /** The map being shown, if any (set by maps). */
  openMapPath: null as string | null,
  /** Draw the open map again after a paper changed (set by maps). */
  redrawMap: () => {},
  closeMap: async (): Promise<void> => {},
  /** Leave the paper being read, whose tab stays open, and forget a paper whose tab was closed (set by reader). */
  leavePaper: () => {},
  closePaper: (_tab: string) => {},
  /** The topic (folder in _Scratch) being shown, if any, and how to show another (set by topics). */
  openTopic: null as string | null,
  showTopic: (_topic: string | null) => {},
  /** The project whose page is shown, if any, how to show another, and how to draw it again (set by project). */
  openProject: null as string | null,
  showProject: (_name: string | null) => {},
  projectChanged: () => {},
  /** Whether the calendar is shown, and how to show or hide it (set by calendar). */
  calendarOpen: false,
  showCalendar: (_on: boolean) => {},
  /** Whether the papers to review are shown, how to show or leave them, and how to add PDFs to them (set by reviews). */
  openReviews: false,
  showReviews: (_on: boolean) => {},
  addReviews: async (_files: File[], _saved?: () => Promise<void>): Promise<void> => {},
  /** Whether the Today page is shown, how to show or leave it, and how to draw it again (set by today). */
  openToday: false,
  showToday: (_on: boolean) => {},
  todayChanged: () => {},
  /** Which of the Dailies and Notes tabs is shown, how to show or leave them, and how to open a note by a link to it (set by writing). */
  openWriting: null as "dailies" | "notes" | null,
  showWriting: (_tab: "dailies" | "notes" | null, _day?: string) => {},
  /** The note of a tab is a daily. */
  dailyTab: false,
  /** The day shown in Dailies, how to show the note of a tab, and how to leave it for the list (set by writing). */
  dailyDay: (): string | null => null,
  showNote: async (_path: string): Promise<void> => {},
  leaveNote: () => {},
  openNote: (_target: string, _from: string) => {},
  /** Draw the main sidebar again, and read the list of maps again (set by nav). */
  navChanged: () => {},
  mapsChanged: async (): Promise<void> => {},
};

/** The open database, with the app's changes applied. */
export function lib(): Library {
  const l = app.store?.library ?? app.localLibrary;
  if (!l) throw new Error("No database open");
  return l;
}

export const online = () => app.store !== null;

/** Apply a change and, when the app has a folder to save in, queue it for saving. */
export async function commit(change: Change): Promise<void> {
  if (app.store) await app.store.change(change);
  else lib().apply(change);
}

export const pdfRoot = () => app.settings.pdfFolder || "PDFs";

export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export const today = () => new Date().toISOString().slice(0, 10);

// Panels (add / organise / import / settings / tools) are pop-ups. Each one is a
// <dialog> around the element with the panel's id.

const panelDialog = (id: string) => $(id).closest("dialog")!;

/** Open a panel over whatever is showing. */
export function openPanel(id: string): void {
  const d = panelDialog(id);
  if (!d.open) d.showModal();
  d.scrollTop = 0;
}

export function closePanel(id: string): void {
  panelDialog(id).close();
}

/** Open one panel and close the others; null closes them all. */
export function showPanel(id: string | null): void {
  for (const d of document.querySelectorAll<HTMLDialogElement>("dialog.panel[open]")) {
    if (!id || d !== panelDialog(id)) d.close();
  }
  if (id) openPanel(id);
}

for (const d of document.querySelectorAll<HTMLDialogElement>("dialog.panel")) {
  d.querySelector<HTMLElement>(".panel-close")!.onclick = () => d.close();
  // Forms only close with the button or Escape, so a stray click doesn't lose what was typed.
  if (d.hasAttribute("data-light"))
    d.addEventListener("pointerdown", (e) => {
      if (e.target === d) d.close();
    });
}

export function readFile(file: File): Promise<Uint8Array> {
  return file.arrayBuffer().then((b) => new Uint8Array(b));
}
