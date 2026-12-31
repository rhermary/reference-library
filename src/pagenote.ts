// A note that isn't a paper's: its editor, preview, saving, and the files added to it.

import type { EditorView } from "@codemirror/view";
import { esc } from "./app";
import type { Article } from "./db";
import { ConflictError } from "./drive";
import { createEditor, insertDrawing, insertFiles, textOf } from "./editor";
import { clickedCite, renderMarkdown } from "./markdown";
import { loadNote, saveCopy, saveNote, type Note } from "./notes";
import { pageSaved } from "./pages";

const TASK = /^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(?=\]\s)/gm;

export interface PageOptions {
  onCite: (key: string) => void;
  /** Buttons before the note's own. */
  tools?: string;
  /** The text was changed here. */
  onChange?: () => void;
  /** The note was saved, or read. */
  onText?: () => void;
}

export class PageNote {
  path: string | null = null;
  protected note: Note | null = null;
  protected view: EditorView | null = null;
  private dirty = false;
  private timer: number | undefined;
  private saving: Promise<void> = Promise.resolve();

  constructor(
    protected root: HTMLElement,
    protected options: PageOptions,
  ) {
    root.innerHTML = `
      <div class="page-head">
        <h3></h3>
        ${options.tools ?? ""}
        <label class="button small ghost" title="Add images or files">Attach<input type="file" multiple data-attach hidden /></label>
        <button class="small ghost" data-draw title="Add a drawing">Draw</button>
        <button class="small ghost" data-mode>Preview</button>
      </div>
      <div class="warn" data-conflict hidden></div>
      <div class="note-edit"></div>
      <div class="note-preview markdown" tabindex="0" hidden></div>
      <p class="muted small" role="status"></p>`;
    root.addEventListener("click", (e) => void this.onClick(e));
    this.part<HTMLInputElement>("[data-attach]").onchange = async (e) => {
      const input = e.target as HTMLInputElement;
      const files = [...(input.files ?? [])];
      input.value = "";
      if (!this.view || !files.length) return;
      this.preview(false);
      await insertFiles(this.view, files, this.path!, (t) => this.say(t));
    };
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") void this.flush();
    });
  }

  protected part<T extends HTMLElement = HTMLElement>(sel: string): T {
    return this.root.querySelector<T>(sel)!;
  }

  protected say(text: string) {
    this.part("[role=status]").textContent = text;
  }

  /** `write` opens it in the editor even if there is something to read. */
  async openPath(path: string, title: string, write = false): Promise<void> {
    const saved = this.close();
    this.path = path;
    this.root.dataset.notePath = path;
    this.part("h3").textContent = title;
    this.say("Loading…");
    await saved;
    if (this.path !== path) return;
    // Not a paper's: only its place and its first text matter.
    const note = await loadNote({ citekey: path, title, note_path: path, note_start: "" } as Article);
    if (this.path !== path || this.view) return;
    this.note = note;
    this.view = createEditor(this.part(".note-edit"), {
      text: note.text,
      placeholder: "Write in Markdown. Type @ to cite a paper, [[ to link a note. Paste or drop images.",
      onChange: () => this.touch(),
      onCite: this.options.onCite,
      notePath: path,
      onSay: (t) => this.say(t),
    });
    this.say(note.localOnly ? "On this device only" : note.eTag ? "Saved" : "");
    this.preview(!write && !!note.text);
    // Written while offline.
    if (note.pending) this.touch();
    this.options.onText?.();
  }

  /** Leave the note. Resolves when it is saved. */
  close(): Promise<void> {
    const saved = this.flush();
    this.view?.destroy();
    this.view = null;
    this.note = null;
    this.path = null;
    this.dirty = false;
    this.part("[data-conflict]").hidden = true;
    this.part(".note-edit").innerHTML = "";
    this.part(".note-preview").innerHTML = "";
    return saved;
  }

  focus(): void {
    if (this.part(".note-preview").hidden) this.view?.focus();
  }

  /** How far it is scrolled, and whether it is in the editor. */
  position(): { top: number; editing: boolean } {
    const editing = !!this.part(".note-preview").hidden;
    return { top: (editing ? this.view?.scrollDOM.scrollTop : this.part(".note-preview").scrollTop) ?? 0, editing };
  }

  scrollTo(top: number): void {
    if (this.part(".note-preview").hidden) this.view?.scrollDOM.scrollTo({ top });
    else this.part(".note-preview").scrollTop = top;
  }

  /** The text as it is on screen. */
  get text(): string {
    return this.view ? textOf(this.view) : "";
  }

  protected preview(on: boolean): void {
    if (!this.view) return;
    const box = this.part(".note-preview");
    if (on) {
      box.innerHTML = renderMarkdown(this.text.replace(/^---\n[\s\S]*?\n---\n/, ""), this.path!);
      const boxes = box.querySelectorAll<HTMLInputElement>("input[type=checkbox]");
      // Only when each box can be told from the others in the text.
      if (boxes.length === [...this.text.matchAll(TASK)].length) boxes.forEach((b) => (b.disabled = false));
    }
    box.hidden = !on;
    this.part(".note-edit").hidden = on;
    this.part("[data-mode]").textContent = on ? "Edit" : "Preview";
  }

  /** Tick or untick the nth task. */
  private tick(n: number): void {
    const task = [...this.text.matchAll(TASK)][n];
    if (!task) return;
    const at = task.index + task[1].length;
    this.view!.dispatch({ changes: { from: at, to: at + 1, insert: task[2] === " " ? "x" : " " } });
  }

  protected async onClick(e: Event): Promise<void> {
    const t = e.target as HTMLElement;
    const key = clickedCite(t);
    if (key) {
      e.preventDefault();
      // In the editor, the citation opens by itself.
      if (t.closest(".note-preview")) this.options.onCite(key);
      return;
    }
    if (t instanceof HTMLInputElement && t.type === "checkbox" && t.closest(".note-preview")) return this.tick([...this.part(".note-preview").querySelectorAll("input[type=checkbox]")].indexOf(t));
    if (t.closest("[data-draw]") && this.view) {
      this.preview(false);
      return insertDrawing(this.view, this.path!);
    }
    if (t.closest("[data-mode]")) {
      this.preview(!!this.part(".note-preview").hidden);
      this.focus();
    }
    if (t.closest("[data-mine]")) {
      this.part("[data-conflict]").hidden = true;
      await this.flush(true);
    }
    if (t.closest("[data-theirs]") && this.note && this.view) {
      // What was typed here isn't lost: it goes next to the other one.
      await saveCopy({ ...this.note, text: this.text });
      this.dirty = false;
      await this.openPath(this.path!, this.part("h3").textContent!);
    }
  }

  private touch(): void {
    this.options.onChange?.();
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
        pageSaved(note.path, text);
        this.options.onText?.();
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
        box.innerHTML = `${esc(this.part("h3").textContent)} was changed on another device since you opened it.
          <div class="row wrap"><button class="small" data-mine>Keep my version</button>
          <button class="small ghost" data-theirs>Load the other, and keep mine as a copy</button></div>`;
      }
    });
    return this.saving;
  }
}
