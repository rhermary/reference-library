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
  closeMap: () => {},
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

/** Apply a change and, when connected to OneDrive, queue it for saving. */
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

/** Show one panel (add / organise / import / settings / tools) and hide the others. */
export function showPanel(id: string | null): void {
  for (const p of ["settings", "tools", "add", "organise", "import"]) {
    $(p).hidden = p !== id;
  }
  if (id) $(id).scrollIntoView({ behavior: "smooth", block: "start" });
}

export function togglePanel(id: string): void {
  const wasOpen = !$(id).hidden;
  showPanel(wasOpen ? null : id);
}

export function readFile(file: File): Promise<Uint8Array> {
  return file.arrayBuffer().then((b) => new Uint8Array(b));
}
