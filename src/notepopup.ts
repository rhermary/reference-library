// A paper's note in a pop-up, over the library, a map or the reader.
// Citations inside it open in the same pop-up, with a Back button.

import { app, commit, esc, lib } from "./app";
import { citeLabel } from "./cite";
import type { Article } from "./db";
import { NotePanel, type Shown } from "./notepanel";
import { shortVenue } from "./venues";

const dialog = document.createElement("dialog");
dialog.id = "note-popup";
dialog.innerHTML = `
  <header>
    <button class="ghost small" data-back hidden>‹ Back</button>
    <div class="heading"><h2></h2><p class="muted small"></p></div>
    <select class="small" data-status aria-label="Reading status"></select>
    <button class="small" data-pdf>Open PDF</button>
    <button class="ghost small" data-close aria-label="Close">✕</button>
  </header>
  <div class="note-panel"></div>`;
document.body.appendChild(dialog);

const part = <T extends HTMLElement>(sel: string) => dialog.querySelector<T>(sel)!;
let trail: Article[] = [];

/** Called around the pop-up, so a panel showing the same note can save before and reload after. */
export const popupHooks = {
  before: async (): Promise<void> => {},
  after: (): void => {},
};

const panel = new NotePanel(part(".note-panel"), {
  onCite: (key) => void openCited(key),
  onGo: (h) => void openPdf(h),
  startInPreview: true,
});

export async function openNotePopup(a: Article): Promise<void> {
  if (!dialog.open) {
    trail = [];
    await popupHooks.before();
    dialog.showModal();
  }
  trail.push(a);
  await show(a);
}

export async function openCited(key: string): Promise<void> {
  const a = lib().byCitekey(key);
  if (a && a.citekey !== (dialog.open ? panel.paper?.citekey : undefined)) await openNotePopup(a);
}

async function show(a: Article): Promise<void> {
  part("h2").textContent = a.title;
  part(".heading p").innerHTML = `${esc(citeLabel(a))} · ${esc(shortVenue(a.venue))} · <code>${esc(a.citekey)}</code>`;
  const { read } = lib().get(a.citekey, a.title) ?? a;
  part("[data-status]").innerHTML = lib()
    .statuses()
    .map((s) => `<option value="${s.read}" ${s.read === read ? "selected" : ""}>${esc(s.meaning)}</option>`)
    .join("");
  part("[data-back]").hidden = trail.length < 2;
  part("[data-pdf]").hidden = !a.pdf_path;
  await panel.open(a);
}

async function openPdf(h?: Shown): Promise<void> {
  const a = panel.paper;
  if (!a?.pdf_path) return;
  await closePopup();
  const reader = await import("./reader");
  await reader.openPaper(a, { at: h });
}

async function closePopup(): Promise<void> {
  if (!dialog.open) return;
  dialog.close();
  await panel.close();
  popupHooks.after();
}

part("[data-close]").onclick = () => void closePopup();
part("[data-status]").onchange = async () => {
  const { citekey, title } = trail[trail.length - 1];
  await commit({ kind: "status", citekey, title, read: Number(part<HTMLSelectElement>("[data-status]").value) });
  app.refresh();
  app.redrawMap();
};
part("[data-pdf]").onclick = () => void openPdf();
part("[data-back]").onclick = () => {
  trail.pop();
  void show(trail[trail.length - 1]);
};
// Escape, and a click outside the box.
dialog.addEventListener("cancel", (e) => {
  e.preventDefault();
  void closePopup();
});
dialog.addEventListener("pointerdown", (e) => {
  if (e.target === dialog) void closePopup();
});
