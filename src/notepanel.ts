// A paper's note with its highlights below, used in the reader and in the pop-up.
//
// The note is Papers/<citekey>.md. Its "## Annotations" section is rewritten from
// the highlights, like the Obsidian plugin does, so they are searchable.

import type { EditorView } from "@codemirror/view";
import { commit, esc, lib } from "./app";
import { copyId, REMOVED, type Shown } from "./carry";
import type { Article, Highlight } from "./db";
import { createEditor, insertDrawing, insertFiles, textOf } from "./editor";
import { clickedCite, renderMarkdown } from "./markdown";
import { body, loadNote, notePathOf, parseAnnotations, saveCopy, saveNote, withAnnotations, type Note } from "./notes";
import { ConflictError } from "./drive";
import { pageSaved } from "./pages";
import { mainKind } from "./pdf";

export const COLORS: Record<string, string> = {
  yellow: "#ffe066",
  green: "#8ce99a",
  blue: "#74c0fc",
  pink: "#faa2c1",
  purple: "#b197fc",
};

export type { Shown };

export interface PanelOptions {
  onCite: (citekey: string) => void;
  /** The user clicked a highlight. */
  onGo: (h: Shown) => void;
  /** Highlights were edited or deleted here. */
  onHighlights?: () => void;
  /** The user wants to say where a highlight goes on the main PDF. */
  onPlace?: (h: Shown) => void;
  /** Stays open under the reader and the pop-up, so it follows the changes made there. */
  behind?: boolean;
}

/** The panel that stays open behind the others. */
let behind: NotePanel | null = null;

/** `elsewhere` is the version they are in. */
export type Drawings = { elsewhere: string; count: number; page: number };

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

export class NotePanel {
  paper: Article | null = null;
  highlights: Shown[] = [];
  /** Whether the PDF that opens first is the official one, when the reader knows. */
  official: boolean | null = null;
  /** Highlights stored in the PDF file. Until the PDF is read, those listed in the note. */
  private pdfHighlights: Shown[] = [];
  private pdfRead = false;
  /** Drawings and typed comments in the other versions of the PDF. */
  private drawings: Drawings[] = [];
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
    if (options.behind) behind = this;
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
    this.highlights = lib().paperHighlights(a.citekey, a.title);
    this.root.innerHTML = `
      <div class="note-tools row">
        <button class="ghost small note-mode">Preview</button>
        <label class="button small ghost" title="Add images or files">Attach<input type="file" multiple class="note-attach" hidden /></label>
        <button class="ghost small note-draw" title="Add a drawing">Draw</button>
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
    this.root.dataset.notePath = notePathOf(a);
    this.$<HTMLInputElement>("note-attach").onchange = (e) => {
      const input = e.target as HTMLInputElement;
      const files = [...(input.files ?? [])];
      input.value = "";
      if (!this.view || !files.length) return;
      this.setPreview(false);
      void insertFiles(this.view, files, notePathOf(a), (t) => this.setState(t));
    };
    this.$("note-draw").onclick = () => {
      if (!this.view) return;
      this.setPreview(false);
      void insertDrawing(this.view, notePathOf(a));
    };
    this.$("note-preview").onclick = (e) => {
      if ((e.target as HTMLElement).closest("[data-write]") && this.view) {
        this.setPreview(false);
        return this.view.dispatch({ selection: { anchor: this.view.state.doc.length }, scrollIntoView: true });
      }
      const key = clickedCite(e.target);
      if (!key) return;
      e.preventDefault();
      this.options.onCite(key);
    };
    this.renderHighlights();
    await closed;
    if (behind !== this && behind?.paper?.citekey === a.citekey) await behind.flush();
    if (this.paper === a) await this.load();
  }

  /** Forget the paper. Resolves when its last changes are saved. */
  close(): Promise<void> {
    const was = this.paper;
    const saved = this.flush();
    if (was && behind !== this) void saved.then(() => (behind?.paper?.citekey === was.citekey ? behind.reload() : undefined));
    this.view?.destroy();
    this.view = null;
    this.note = null;
    this.paper = null;
    this.pdfHighlights = [];
    this.pdfRead = false;
    this.drawings = [];
    this.official = null;
    this.rest = "";
    this.dirty = false;
    this.root.innerHTML = "";
    return saved;
  }

  /** Load the note again, after it was edited in another panel. */
  async reload(): Promise<void> {
    if (!this.paper || this.dirty) return;
    this.highlights = lib().paperHighlights(this.paper.citekey, this.paper.title);
    await this.load();
  }

  private async load(): Promise<void> {
    const a = this.paper!;
    try {
      const note = await loadNote(a);
      if (this.paper !== a) return;
      // To read at first. Loaded again, it stays as it is.
      const first = !this.note;
      this.note = note;
      // Highlights made in Adobe are only known from the note until the PDF is opened.
      const { items, rest } = parseAnnotations(note.text);
      const own = new Set(this.highlights.map((h) => `${h.page} ${squash(h.text)}`));
      this.rest = rest;
      if (!this.pdfRead) {
        // The note also says which ones are only in another version of the PDF.
        for (const i of items) for (const h of this.highlights) if (i.elsewhere && i.page === h.page && i.text === squash(h.text)) h.elsewhere = i.elsewhere;
        this.pdfHighlights = items
          .filter((h) => !own.has(`${h.page} ${h.text}`))
          .map((h, i) => ({ ...h, id: `note-${i}`, citekey: a.citekey, title: a.title, rects: [], color: "var(--control)", created: "", fromPdf: true }));
      }
      this.view?.destroy();
      const box = this.$("note-edit");
      box.innerHTML = "";
      this.view = createEditor(box, {
        text: body(note.text),
        placeholder: "Write your notes in Markdown. Type @ and a citekey to cite a paper.",
        onChange: () => this.touch(),
        onCite: this.options.onCite,
        notePath: note.path,
        onSay: (t) => this.setState(t),
        popupParent: this.root.closest<HTMLElement>("dialog, #viewer") ?? undefined,
      });
      this.setState(note.localOnly ? "On this device only" : note.eTag ? "Saved" : "New note");
      if (!this.$("note-preview").hidden || first) this.setPreview(true);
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
    if (on) {
      const text = textOf(this.view).replace(/^---\n[\s\S]*?\n---\n/, "");
      // A new note only has the paper's title.
      const empty = !text.replace(/^\s*# .*/, "").trim();
      this.$("note-preview").innerHTML = renderMarkdown(text, this.note?.path) + (empty ? `<p><button class="link" data-write>Nothing written yet. Click to write.</button></p>` : "");
    }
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
    this.saveComments();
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
        Object.assign(note, { localOnly: false, pending: false }, saved);
        // Those of PDFs in Scratch are searched like the free notes.
        if (paper?.note_path) pageSaved(note.path, text);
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

  saveComments() {
    for (const id of this.editedComments) {
      const h = this.highlights.find((x) => x.id === id);
      if (h) void commit({ kind: "highlight-edit", id, comment: h.comment });
    }
    this.editedComments.clear();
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
    return [...this.highlights, ...this.pdfHighlights].sort((a, b) => Number(!!a.elsewhere) - Number(!!b.elsewhere) || a.page - b.page || (a.rects[0]?.y ?? 0) - (b.rects[0]?.y ?? 0));
  }

  add(added: Highlight[]) {
    this.highlights.push(...added);
    this.renderHighlights();
    this.touch(500);
  }

  /** The highlights as they are once the PDFs were read. They replace the ones listed in the note. */
  setHighlights(own: Shown[], inFiles: Shown[], drawings: Drawings[], changed: boolean) {
    // A comment may have been typed meanwhile.
    for (const h of own) if (this.editedComments.has(h.id)) h.comment = this.highlights.find((x) => x.id === h.id)?.comment ?? h.comment;
    this.pdfRead = true;
    this.highlights = own;
    this.pdfHighlights = inFiles;
    this.drawings = drawings;
    this.renderHighlights();
    if (changed) this.touch(500);
  }

  private renderHighlights() {
    const list = this.$("hl-list");
    if (!list) return;
    const all = this.all();
    const typing = document.activeElement instanceof HTMLTextAreaElement && list.contains(document.activeElement) ? document.activeElement : null;
    const typingIn = typing?.closest<HTMLElement>("li")?.dataset.id;
    this.$("hl-count").textContent = all.length ? `(${all.length})` : "";
    const { onPlace } = this.options;
    const item = (h: Shown) => `<li data-id="${esc(h.id)}">
          <div class="hl-head"><span class="dot" style="background:${esc(COLORS[h.color] ?? h.color)}"></span>
            ${h.elsewhere === REMOVED ? `<span class="muted">p. ${h.page}, ${REMOVED}</span>` : `<button class="link" data-go>p. ${h.page}${h.elsewhere ? `, ${esc(h.elsewhere)}` : ""}</button>`}
            ${onPlace && (h.elsewhere || h.id === copyId(h.id)) ? `<button class="link" data-place>${h.elsewhere ? "Place by hand" : "Move"}</button>` : ""}
            ${h.fromPdf ? `<span class="muted small">in the PDF file</span>` : `<button class="link danger" data-del>Delete</button>`}</div>
          <blockquote data-go>${esc(h.text)}</blockquote>
          ${h.fromPdf ? (h.comment ? `<p class="small">${esc(h.comment)}</p>` : "") : `<textarea data-comment rows="1" placeholder="Comment…">${esc(h.comment)}</textarea>`}
        </li>`;
    const here = all.filter((h) => !h.elsewhere);
    const lost = all.filter((h) => h.elsewhere);
    const main = (this.official ?? (this.paper && mainKind(this.paper) === "official")) ? "official" : "main";
    list.innerHTML =
      (here.length ? here.map(item).join("") : `<li class="muted">No highlights yet. Select text in the PDF to add one.</li>`) +
      (lost.length ? `<li class="hl-lost"><strong>Not found in the ${main} version (${lost.length})</strong></li>${lost.map(item).join("")}` : "") +
      this.drawings
        .map((d, i) => `<li class="muted small">${d.count} drawing${d.count === 1 ? "" : "s"} or comment${d.count === 1 ? "" : "s"} only in the ${esc(d.elsewhere)}. <button class="link" data-drawing="${i}">Open</button></li>`)
        .join("");
    if (typing && typingIn) {
      const box = list.querySelector<HTMLTextAreaElement>(`li[data-id="${CSS.escape(typingIn)}"] textarea`);
      box?.focus();
      box?.setSelectionRange(typing.selectionStart, typing.selectionEnd);
    }

    list.onclick = async (e) => {
      const t = e.target as HTMLElement;
      const drawing = this.drawings[Number(t.dataset.drawing ?? -1)];
      if (drawing) return this.options.onGo({ page: drawing.page, rects: [], elsewhere: drawing.elsewhere } as unknown as Shown);
      const h = all.find((x) => x.id === t.closest<HTMLElement>("li[data-id]")?.dataset.id);
      if (!h) return;
      if (t.closest("[data-go]")) this.options.onGo(h);
      if (t.closest("[data-place]")) onPlace?.(h);
      if (t.closest("[data-del]")) {
        this.highlights = this.highlights.filter((x) => x.id !== h.id);
        await commit({ kind: "highlight-delete", id: h.id });
        // With the one it was copied from, if that was made in the app.
        const original = h.id.startsWith("copy-") && h.id.slice(5);
        if (original && lib().highlights(h.citekey, h.title).some((x) => x.id === original)) await commit({ kind: "highlight-delete", id: original });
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
