// KaTeX, in a file of its own so that it is only loaded for a note with maths.

import katex from "katex";
import "katex/dist/katex.min.css";

export function draw(el: HTMLElement): void {
  const tex = el.dataset.tex!;
  delete el.dataset.tex;
  // A mistake in a formula is shown in red, where it is.
  katex.render(tex, el, { displayMode: el.classList.contains("display"), throwOnError: false, strict: "ignore" });
}
