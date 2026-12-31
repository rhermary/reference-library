// A paper's note with its highlights below, used in the reader and in the pop-up.
//
// The note is Notes/<citekey>.md. Its "## Annotations" section is rewritten from
// the highlights, like the Obsidian plugin does, so they are searchable.

import type { EditorView } from "@codemirror/view";
import { commit, esc, lib } from "./app";
import type { Article, Highlight } from "./db";
import { createEditor, textOf } from "./editor";
import { clickedCite, renderMarkdown } from "./markdown";
import { body, loadNote, notePathOf, parseAnnotations, saveCopy, saveNote, withAnnotations, type Note } from "./notes";
import { ConflictError } from "./drive";

export const COLORS: Record<string, string> = {
  yellow: "#ffe066",
  green: "#8ce99a",
  blue: "#74c0fc",
  pink: "#faa2c1",
  purple: "#b197fc",
};

export type Shown = Highlight & { fromPdf?: boolean };

export interface PanelOptions {
  onCite: (citekey: string) => void;
  /** The user clicked a highlight. */
  onGo: (h: Shown) => void;
  /** Highlights were edited or deleted here. */
  onHighlights?: () => void;
  /** Show an existing note rendered rather than in the editor. */
  startInPreview?: boolean;
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

export class NotePanel {
  paper: Article | null = null;
  highlights: Shown[] = [];
  /** Highlights stored in the PDF file. Until the PDF is read, those listed in the note. */
  private pdfHighlights: Shown[] = [];
  private pdfRead = false;
  /** Text of the Annotations section that isn't a highlight. */
  private rest = "";
  private note: Note | null = null;
  private view: EditorView | null = null;
  private dirty = false;
  private editedComments = new Set<string>();
  private timer: number | undefined;
  private saving: Promise<void> = Promise.resolve();

  constructor(
    private root: HTMLElement,
    private options: PanelOptions,
  ) {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") void this.flush();
    });
  }

  private $<T extends HTMLElement = HTMLElement>(cls: string): T {
    return this.root.querySelector<T>(`.${cls}`)!;
  }

  async open(a: Article): Promise<void> {
    // Nothing of the previous paper is left on screen while its note is being saved.
    const closed = this.close();
    this.paper = a;
    this.highlights = lib().highlights(a.citekey, a.title);
    this.root.innerHTML = `
      <div class="note-tools row">
        <button class="ghost small note-mode">Preview</button>
        <span class="muted small note-path">${esc(notePathOf(a))}</span>
        <span class="muted small note-state">Loading…</span>
      </div>
      <div class="warn note-conflict" hidden></div>
      <div class="note-edit"></div>
      <div class="note-preview markdown" tabindex="0" hidden></div>
      <section class="hl-box" aria-label="Highlights">
        <h3>Highlights <span class="hl-count"></span></h3>
        <ul class="hl-list"></ul>
      </section>`;
    this.$("note-mode").onclick = () => this.setPreview(!!this.$("note-preview").hidden);
    this.$("note-preview").onclick = (e) => {
      const key = clickedCite(e.target);
      if (!key) return;
      e.preventDefault();
      this.options.onCite(key);
    };
    this.renderHighlights();
    await closed;
    if (this.paper === a) await this.load();
  }

  /** Forget the paper. Resolves when its last changes are saved. */
  close(): Promise<void> {
    const saved = this.flush();
    this.view?.destroy();
    this.view = null;
    this.note = null;
    this.paper = null;
    this.pdfHighlights = [];
    this.pdfRead = false;
    this.rest = "";
    this.dirty = false;
    this.root.innerHTML = "";
    return saved;
  }

  /** Load the note again, after it was edited in another panel. */
  async reload(): Promise<void> {
    if (!this.paper || this.dirty) return;
    this.highlights = lib().highlights(this.paper.citekey, this.paper.title);
    await this.load();
  }

  private async load(): Promise<void> {
    const a = this.paper!;
    try {
      const note = await loadNote(a);
      if (this.paper !== a) return;
      this.note = note;
      // Highlights made in Adobe are only known from the note until the PDF is opened.
      const { items, rest } = parseAnnotations(note.text);
      const own = new Set(this.highlights.map((h) => `${h.page} ${squash(h.text)}`));
      this.rest = rest;
      if (!this.pdfRead)
        this.pdfHighlights = items
          .filter((h) => !own.has(`${h.page} ${h.text}`))
          .map((h, i) => ({ ...h, id: `note-${i}`, citekey: a.citekey, title: a.title, rects: [], color: "var(--control)", created: "", fromPdf: true }));
      this.view?.destroy();
      const box = this.$("note-edit");
      box.innerHTML = "";
      this.view = createEditor(box, {
        text: body(note.text),
        placeholder: "Write your notes in Markdown. Type @ and a citekey to cite a paper.",
        onChange: () => this.touch(),
        onCite: this.options.onCite,
        popupParent: this.root.closest<HTMLElement>("dialog, #viewer") ?? undefined,
      });
      this.setState(note.localOnly ? "On this device only" : note.eTag ? "Saved" : "New note");
      if (!this.$("note-preview").hidden || (this.options.startInPreview && note.eTag)) this.setPreview(true);
      this.renderHighlights();
      if (this.dirty) this.touch(500);
    } catch (err) {
      this.setState(`Could not load the note: ${(err as Error).message}`);
    }
  }

  private setState(text: string) {
    const el = this.$("note-state");
    if (el) el.textContent = text;
  }

  private setPreview(on: boolean) {
    if (!this.view) return;
    if (on) this.$("note-preview").innerHTML = renderMarkdown(textOf(this.view).replace(/^---\n[\s\S]*?\n---\n/, ""));
    this.$("note-preview").hidden = !on;
    this.$("note-edit").hidden = on;
    this.$("note-mode").textContent = on ? "Edit" : "Preview";
    if (!on) this.view.focus();
  }

  // ---------- Saving ----------

  private touch(delay = 2000) {
    this.dirty = true;
    this.setState("Unsaved");
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.flush(), delay);
  }

  /** Save the note now if it changed: the text written by hand plus the Annotations section. */
  flush(force = false): Promise<void> {
    window.clearTimeout(this.timer);
    for (const id of this.editedComments) {
      const h = this.highlights.find((x) => x.id === id);
      if (h) void commit({ kind: "highlight-edit", id, comment: h.comment });
    }
    this.editedComments.clear();
    const { note, view, paper } = this;
    if (!note || !view || (!this.dirty && !force)) return this.saving;
    // The text is taken now, so the panel can move on to another paper while this is uploaded.
    const text = withAnnotations(textOf(view), this.all(), this.rest);
    this.dirty = false;
    this.setState("Saving…");
    this.saving = this.saving.then(async () => {
      const current = () => this.paper === paper && this.note === note;
      try {
        // Update the same object, so a save queued after this one uses the new eTag.
        const saved = await saveNote({ ...note, text }, force);
        Object.assign(note, { localOnly: false }, saved);
        if (current() && !this.dirty) this.setState(note.localOnly ? "Saved on this device only" : "Saved");
      } catch (err) {
        if (current()) {
          this.dirty = true;
          if (err instanceof ConflictError) this.showConflict();
          else this.setState(`Not saved: ${(err as Error).message}`);
        } else if (err instanceof ConflictError) await saveCopy({ ...note, text }).catch(() => undefined);
      }
    });
    return this.saving;
  }

  private showConflict() {
    this.setState("Changed elsewhere");
    const box = this.$("note-conflict");
    box.hidden = false;
    box.innerHTML = `This note was changed somewhere else (Obsidian or another device) since you opened it.
      <div class="row"><button class="small" data-mine>Keep my version</button>
      <button class="small ghost" data-theirs>Load the other version</button></div>`;
    box.querySelector<HTMLElement>("[data-mine]")!.onclick = () => {
      box.hidden = true;
      void this.flush(true);
    };
    box.querySelector<HTMLElement>("[data-theirs]")!.onclick = () => {
      box.hidden = true;
      this.dirty = false;
      void this.load();
    };
  }

  // ---------- Highlights ----------

  private all(): Shown[] {
    return [...this.highlights, ...this.pdfHighlights].sort((a, b) => a.page - b.page || (a.rects[0]?.y ?? 0) - (b.rects[0]?.y ?? 0));
  }

  add(added: Highlight[]) {
    this.highlights.push(...added);
    this.renderHighlights();
    this.touch(500);
  }

  /** The highlights read from the PDF file replace the ones listed in the note. */
  setPdfHighlights(list: Shown[]) {
    this.pdfRead = true;
    this.pdfHighlights = list;
    this.renderHighlights();
  }

  private renderHighlights() {
    const list = this.$("hl-list");
    if (!list) return;
    const all = this.all();
    this.$("hl-count").textContent = all.length ? `(${all.length})` : "";
    list.innerHTML = all.length
      ? all
          .map(
            (h) => `<li data-id="${esc(h.id)}">
          <div class="hl-head"><span class="dot" style="background:${esc(COLORS[h.color] ?? h.color)}"></span>
            <button class="link" data-go>p. ${h.page}</button>
            ${h.fromPdf ? `<span class="muted small">in the PDF file</span>` : `<button class="link danger" data-del>Delete</button>`}</div>
          <blockquote data-go>${esc(h.text)}</blockquote>
          ${h.fromPdf ? (h.comment ? `<p class="small">${esc(h.comment)}</p>` : "") : `<textarea data-comment rows="1" placeholder="Comment…">${esc(h.comment)}</textarea>`}
        </li>`,
          )
          .join("")
      : `<li class="muted">No highlights yet. Select text in the PDF to add one.</li>`;

    list.onclick = async (e) => {
      const t = e.target as HTMLElement;
      const h = all.find((x) => x.id === t.closest<HTMLElement>("li[data-id]")?.dataset.id);
      if (!h) return;
      if (t.closest("[data-go]")) this.options.onGo(h);
      if (t.closest("[data-del]")) {
        this.highlights = this.highlights.filter((x) => x.id !== h.id);
        await commit({ kind: "highlight-delete", id: h.id });
        this.renderHighlights();
        this.touch(500);
        this.options.onHighlights?.();
      }
    };
    list.oninput = (e) => {
      const ta = e.target as HTMLTextAreaElement;
      const h = this.highlights.find((x) => x.id === ta.closest<HTMLElement>("li")?.dataset.id);
      if (!h) return;
      h.comment = ta.value;
      this.editedComments.add(h.id);
      this.touch();
    };
  }
}
