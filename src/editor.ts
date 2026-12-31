// Text editor for notes and map cards (CodeMirror). Typing @ suggests papers by
// citekey; the chosen one is stored as [[citekey|Kim et al., 2023]] and shown as
// a clickable [Kim et al., 2023]. Typing [[ suggests notes. Images and files pasted or
// dropped are put next to the note, and images are shown in the text.

import { acceptCompletion, autocompletion, completionKeymap, completionStatus, type Completion, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  MatchDecorator,
  ViewPlugin,
  WidgetType,
  keymap,
  placeholder,
  tooltips,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";
import { lib } from "./app";
import { LINK, citeLabel, citeLink, citedPaper } from "./cite";
import { attach, isDrawing, isImage, linkable, nameOf } from "./pages";

class CiteWidget extends WidgetType {
  constructor(
    readonly key: string,
    readonly label: string,
    readonly title: string,
    readonly onCite: (key: string) => void,
  ) {
    super();
  }
  eq(other: CiteWidget) {
    return other.key === this.key && other.label === this.label;
  }
  toDOM() {
    const el = document.createElement("a");
    el.className = "cite";
    el.href = "#";
    el.title = this.title;
    el.textContent = `[${this.label}]`;
    el.onmousedown = (e) => e.preventDefault();
    el.onclick = (e) => {
      e.preventDefault();
      this.onCite(this.key);
    };
    return el;
  }
  ignoreEvent() {
    return true;
  }
}

function citations(onCite: (key: string) => void) {
  const matcher = new MatchDecorator({
    regexp: new RegExp(LINK.source, "g"),
    decoration: (m) => {
      const a = citedPaper(m[1]);
      return a ? Decoration.replace({ widget: new CiteWidget(a.citekey, m[2] ?? citeLabel(a), a.title, onCite) }) : null;
    },
  });
  return ViewPlugin.fromClass(
    class {
      set: DecorationSet;
      constructor(view: EditorView) {
        this.set = matcher.createDeco(view);
      }
      update(u: ViewUpdate) {
        this.set = matcher.updateDeco(u, this.set);
      }
    },
    {
      decorations: (p) => p.set,
      // The cursor steps over a citation, and Backspace removes it whole.
      provide: (p) => EditorView.atomicRanges.of((view) => view.plugin(p)?.set ?? Decoration.none),
    },
  );
}

class PictureWidget extends WidgetType {
  constructor(
    readonly target: string,
    readonly width: string,
  ) {
    super();
  }
  eq(other: PictureWidget) {
    return other.target === this.target && other.width === this.width;
  }
  toDOM(view: EditorView) {
    const img = document.createElement("img");
    img.className = isDrawing(this.target) ? "cm-picture drawing" : "cm-picture";
    img.dataset.file = this.target;
    img.alt = this.target;
    if (this.width) img.width = Number(this.width);
    img.onload = () => view.requestMeasure();
    return img;
  }
}

const pictureMatcher = new MatchDecorator({
  regexp: new RegExp(`!${LINK.source}`, "g"),
  decoration: (m) => (isImage(m[1]) || isDrawing(m[1]) ? Decoration.replace({ widget: new PictureWidget(m[1], /^\d+/.exec(m[2] ?? "")?.[0] ?? "") }) : null),
});

/** Pictures in the text, which Backspace removes whole. */
const pictures = ViewPlugin.fromClass(
  class {
    set: DecorationSet;
    constructor(view: EditorView) {
      this.set = pictureMatcher.createDeco(view);
    }
    update(u: ViewUpdate) {
      this.set = pictureMatcher.updateDeco(u, this.set);
    }
  },
  { decorations: (p) => p.set, provide: (p) => EditorView.atomicRanges.of((view) => view.plugin(p)?.set ?? Decoration.none) },
);

/** Write something on a line of its own, where the cursor is. */
function insertLine(view: EditorView, text: string): void {
  const { from, to } = view.state.selection.main;
  const insert = `${from && view.state.sliceDoc(from - 1, from) !== "\n" ? "\n" : ""}${text}\n`;
  view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, scrollIntoView: true });
}

/** The cursor was never put anywhere: add at the end. */
function ready(view: EditorView): void {
  if (!view.hasFocus && !view.state.selection.main.to) view.dispatch({ selection: { anchor: view.state.doc.length } });
}

/** Write something in the text, where the cursor is. */
export function insertText(view: EditorView, text: string): void {
  ready(view);
  view.dispatch(view.state.replaceSelection(text), { scrollIntoView: true });
}

/** Make a drawing and show it where the cursor is. */
export async function insertDrawing(view: EditorView, notePath: string): Promise<void> {
  ready(view);
  const { newDrawingPath, openDrawing } = await import("./drawing");
  const path = newDrawingPath(notePath);
  if (await openDrawing(path)) insertLine(view, `![[${nameOf(path)}]]`);
}

/** Put files next to the note and show them where the cursor is. */
export async function insertFiles(view: EditorView, files: File[], notePath: string, say: (text: string) => void): Promise<void> {
  ready(view);
  for (const [i, file] of files.entries()) {
    say(files.length > 1 ? `Adding file ${i + 1} of ${files.length}…` : "Adding the file…");
    try {
      insertLine(view, await attach(notePath, file));
    } catch (err) {
      return say(`${file.name || "The file"} was not added: ${(err as Error).message}`);
    }
  }
}

function suggestNote(ctx: CompletionContext): CompletionResult | null {
  const typed = ctx.matchBefore(/\[\[[^\][\n|]*/);
  if (!typed) return null;
  const closed = ctx.state.sliceDoc(ctx.pos, ctx.pos + 2) === "]]";
  const options = linkable().map((n): Completion & { paperTitle: string } => ({ label: n.name, paperTitle: n.folder, apply: closed ? n.name : `${n.name}]]` }));
  return { from: typed.from + 2, options, validFor: /^[^\][\n|]*$/ };
}

function suggest(ctx: CompletionContext): CompletionResult | null {
  const typed = ctx.matchBefore(/(?:^|[^\p{L}\p{N}_@])@[\p{L}\p{N}_:-]+/u);
  if (!typed) return null;
  const at = typed.text.indexOf("@");
  const options = lib()
    .citeSearch(typed.text.slice(at + 1))
    .map((a): Completion & { paperTitle: string } => ({ label: a.citekey, detail: citeLabel(a), paperTitle: a.title, apply: citeLink(a) }));
  return { from: typed.from + at, options, filter: false };
}

export interface EditorOptions {
  text: string;
  placeholder?: string;
  onChange?: () => void;
  onCite: (key: string) => void;
  /** Escape or Ctrl/Cmd + Enter. */
  onDone?: () => void;
  /** Where the suggestion list goes, when the editor's own box would cut it off. */
  popupParent?: HTMLElement;
  /** The file being edited, for a text that can have images and files. */
  notePath?: string;
  /** Tell how adding a file goes. */
  onSay?: (text: string) => void;
}

export function createEditor(parent: HTMLElement, o: EditorOptions): EditorView {
  const done = () => (o.onDone?.(), !!o.onDone);
  return new EditorView({
    parent,
    state: EditorState.create({
      doc: o.text,
      extensions: [
        history(),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({ spellcheck: "true", autocorrect: "on", autocapitalize: "sentences", "aria-label": "Note text" }),
        o.placeholder ? placeholder(o.placeholder) : [],
        o.popupParent ? tooltips({ parent: o.popupParent, position: "fixed" }) : [],
        autocompletion({
          override: [suggest, suggestNote],
          icons: false,
          defaultKeymap: false,
          addToOptions: [
            {
              position: 90,
              render: (c) => {
                const el = document.createElement("div");
                el.className = "cite-title";
                el.textContent = (c as Completion & { paperTitle: string }).paperTitle;
                return el;
              },
            },
          ],
        }),
        citations(o.onCite),
        o.notePath ? [pictures, filesIn(o.notePath, o.onSay ?? (() => {}))] : [],
        // Escape closes the list of suggestions if it is showing, and ends the edit otherwise.
        keymap.of([{ key: "Escape", run: (view) => completionStatus(view.state) !== "active" && done() }, { key: "Mod-Enter", run: done }, { key: "Tab", run: acceptCompletion }]),
        keymap.of([...completionKeymap, ...defaultKeymap, ...historyKeymap]),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) o.onChange?.();
        }),
      ],
    }),
  });
}

function filesIn(notePath: string, say: (text: string) => void) {
  const take = (e: Event, data: DataTransfer | null, view: EditorView): boolean => {
    const files = [...(data?.files ?? [])];
    // Text copied from a page or a document can come with a picture of it.
    if (!files.length || data!.types.includes("text/plain")) return false;
    e.preventDefault();
    void insertFiles(view, files, notePath, say);
    return true;
  };
  return [
    EditorView.editorAttributes.of({ "data-takes-files": "" }),
    EditorView.domEventHandlers({
      paste: (e, view) => take(e, e.clipboardData, view),
      drop: (e, view) => {
        if (e.dataTransfer?.files.length) {
          const pos = view.posAtCoords({ x: e.clientX, y: e.clientY });
          if (pos !== null) view.dispatch({ selection: { anchor: pos } });
        }
        return take(e, e.dataTransfer, view);
      },
    }),
  ];
}

/** The current text. */
export function textOf(view: EditorView): string {
  return view.state.doc.toString();
}
