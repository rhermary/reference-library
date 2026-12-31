// The note of a day: Daily/YYYY-MM-DD.md in the app folder, plain Markdown like Obsidian's daily notes.
// The file is only made once something is written.

import type { EditorView } from "@codemirror/view";
import { esc } from "./app";
import { addDays, localDay, utc } from "./dates";
import type { Article } from "./db";
import { ConflictError } from "./drive";
import { createEditor, textOf } from "./editor";
import { clickedCite, renderMarkdown } from "./markdown";
import { loadNote, saveCopy, saveNote, type Note } from "./notes";

export const DAILY_FOLDER = "Daily";
const TASK = /^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(?=\]\s)/gm;

const dayText = (d: string) => new Date(utc(d)).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });

export class DailyNote {
  private day = localDay();
  /** The day it was when the note was opened: at midnight, today's note becomes another one. */
  private opened = localDay();
  private note: Note | null = null;
  private view: EditorView | null = null;
  private dirty = false;
  private timer: number | undefined;
  private saving: Promise<void> = Promise.resolve();

  constructor(
    private root: HTMLElement,
    private onCite: (key: string) => void,
  ) {
    root.innerHTML = `
      <div class="daily-head">
        <h3></h3>
        <button class="small ghost" data-step="-1" aria-label="Previous day">‹</button>
        <button class="small ghost" data-step="1" aria-label="Next day">›</button>
        <button class="small ghost" data-mode>Preview</button>
      </div>
      <div class="warn" data-conflict hidden></div>
      <div class="note-edit"></div>
      <div class="note-preview markdown" tabindex="0" hidden></div>
      <p class="muted small" role="status"></p>`;
    root.addEventListener("click", (e) => void this.onClick(e));
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") void this.flush();
      else if (this.note && this.opened !== localDay() && this.day === this.opened) void this.open(localDay());
    });
  }

  private part<T extends HTMLElement = HTMLElement>(sel: string): T {
    return this.root.querySelector<T>(sel)!;
  }

  private say(text: string) {
    this.part("[role=status]").textContent = text;
  }

  /** Show the note of today, unless one is open already. */
  start(): void {
    if (!this.view) void this.open(localDay());
  }

  async open(day: string): Promise<void> {
    const saved = this.flush();
    this.view?.destroy();
    this.view = null;
    this.note = null;
    this.dirty = false;
    this.day = day;
    this.opened = localDay();
    const today = localDay();
    this.part("h3").textContent = day === today ? "Today’s note" : dayText(day);
    this.part<HTMLButtonElement>('[data-step="1"]').disabled = day >= today;
    this.part("[data-conflict]").hidden = true;
    this.part(".note-edit").innerHTML = "";
    this.say("Loading…");
    await saved;
    if (this.day !== day) return;
    // A note that isn't a paper's: only its place and its first text matter.
    const note = await loadNote({ citekey: day, title: day, note_path: `${DAILY_FOLDER}/${day}.md`, note_start: "" } as Article);
    if (this.day !== day || this.view) return;
    this.note = note;
    this.view = createEditor(this.part(".note-edit"), {
      text: note.text,
      placeholder: "Write in Markdown. Type @ and a citekey to cite a paper.",
      onChange: () => this.touch(),
      onCite: this.onCite,
    });
    this.say(note.localOnly ? "On this device only" : note.eTag ? "Saved" : "");
    this.preview(day !== today && !!note.text);
    // Written while offline.
    if (note.pending) this.touch();
  }

  private preview(on: boolean): void {
    if (!this.view) return;
    const box = this.part(".note-preview");
    if (on) {
      box.innerHTML = renderMarkdown(textOf(this.view).replace(/^---\n[\s\S]*?\n---\n/, ""));
      const boxes = box.querySelectorAll<HTMLInputElement>("input[type=checkbox]");
      // Only when each box can be told from the others in the text.
      if (boxes.length === [...textOf(this.view).matchAll(TASK)].length) boxes.forEach((b) => (b.disabled = false));
    }
    box.hidden = !on;
    this.part(".note-edit").hidden = on;
    this.part("[data-mode]").textContent = on ? "Edit" : "Preview";
  }

  /** Tick or untick the nth task. */
  private tick(n: number): void {
    const task = [...textOf(this.view!).matchAll(TASK)][n];
    if (!task) return;
    const at = task.index + task[1].length;
    this.view!.dispatch({ changes: { from: at, to: at + 1, insert: task[2] === " " ? "x" : " " } });
  }

  private async onClick(e: Event): Promise<void> {
    const t = e.target as HTMLElement;
    const key = clickedCite(t);
    if (key) {
      e.preventDefault();
      // In the editor, the citation opens by itself.
      if (t.closest(".note-preview")) this.onCite(key);
      return;
    }
    if (t instanceof HTMLInputElement && t.closest(".note-preview")) return this.tick([...this.part(".note-preview").querySelectorAll("input[type=checkbox]")].indexOf(t));
    const step = t.closest<HTMLElement>("[data-step]")?.dataset.step;
    if (step) return this.open(addDays(this.day, Number(step)));
    if (t.closest("[data-mode]")) {
      this.preview(!!this.part(".note-preview").hidden);
      if (this.part(".note-preview").hidden) this.view?.focus();
    }
    if (t.closest("[data-mine]")) {
      this.part("[data-conflict]").hidden = true;
      await this.flush(true);
    }
    if (t.closest("[data-theirs]") && this.note && this.view) {
      // What was typed here isn't lost: it goes next to the other one.
      await saveCopy({ ...this.note, text: textOf(this.view) });
      this.dirty = false;
      await this.open(this.day);
    }
  }

  private touch(): void {
    this.dirty = true;
    this.say("Unsaved");
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.flush(), 2000);
  }

  flush(force = false): Promise<void> {
    window.clearTimeout(this.timer);
    const { note, view } = this;
    if (!note || !view || (!this.dirty && !force)) return this.saving;
    const text = textOf(view);
    this.dirty = false;
    this.say("Saving…");
    this.saving = this.saving.then(async () => {
      const current = () => this.note === note;
      try {
        // The same object is updated, so a save queued after this one knows the new version.
        Object.assign(note, { localOnly: false, pending: false }, await saveNote({ ...note, text }, force));
        if (current() && !this.dirty) this.say(note.localOnly ? "Saved on this device only" : "Saved");
      } catch (err) {
        if (!current()) {
          if (err instanceof ConflictError) await saveCopy({ ...note, text }).catch(() => undefined);
          return;
        }
        this.dirty = true;
        if (!(err instanceof ConflictError)) return this.say(`Not saved: ${(err as Error).message}`);
        this.say("Changed elsewhere");
        const box = this.part("[data-conflict]");
        box.hidden = false;
        box.innerHTML = `${esc(this.day)} was changed on another device since you opened it.
          <div class="row wrap"><button class="small" data-mine>Keep my version</button>
          <button class="small ghost" data-theirs>Load the other, and keep mine as a copy</button></div>`;
      }
    });
    return this.saving;
  }
}
