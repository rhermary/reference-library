// Text editor for notes and map cards (CodeMirror). Typing @ suggests papers by
// citekey; the chosen one is stored as [[citekey|Kim et al., 2023]] and shown as
// a clickable [Kim et al., 2023].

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
          override: [suggest],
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

/** The current text. */
export function textOf(view: EditorView): string {
  return view.state.doc.toString();
}
