// The order of the papers to read. Only the ones put in order are saved; the rest follow, newest first.

import { commit, lib } from "./app";
import type { Article } from "./db";

/** More papers than anyone puts in order by hand. */
const MAX = 200;
const same = (a: Article, b: Article) => a.citekey === b.citekey && a.title === b.title;

/** Move a paper to a place in `list`, the papers in their present order. */
export async function moveTo(list: Article[], a: Article, to: number): Promise<void> {
  const from = list.findIndex((x) => same(x, a));
  const next = list.filter((x) => !same(x, a));
  next.splice(to, 0, a);
  // Everything above the paper must keep its place, and so must the papers already in order.
  const upTo = Math.max(from, to, lib().ordered() - 1) + 1;
  await commit({ kind: "read-next", items: next.slice(0, upTo).map(({ citekey, title }) => ({ citekey, title })) });
}

export async function putFirst(a: Article): Promise<void> {
  await moveTo(lib().toRead(MAX).filter((x) => !same(x, a)), a, 0);
}

export const readNext = () => lib().toRead(MAX);
