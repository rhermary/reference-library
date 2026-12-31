// Short venue names ("CVPR", "NeurIPS", "TKDE"), from whatever DBLP, OpenAlex or the
// crawler wrote. The database keeps the original text; the app shows and groups by
// the short name, and uses it for PDF folders.
// The rules live in shared/venues.json, also used by tools/organise_pdfs.py.

import data from "../shared/venues.json";

const RULES = (data.rules as [string, string, string][]).map(
  ([pattern, flags, name]) => [new RegExp(pattern, flags), name] as const,
);

/** Long names to start with; the ones in the library's venues table win. */
export const LONG_NAMES: Record<string, string> = data.names;

/** Names changed or added in the library: any name in lower case -> the short name now. Set by db.ts. */
let known = new Map<string, string>();
export function setKnownVenues(names: Map<string, string>): void {
  known = names;
}

export function shortVenue(venue: string | null | undefined): string {
  const v = (venue ?? "").trim();
  if (!v) return "";
  const own = known.get(v.toLowerCase());
  if (own) return own;
  const short = RULES.find(([re]) => re.test(v))?.[1] ?? v;
  return known.get(short.toLowerCase()) ?? short;
}

/** Whether a short name can be a folder name as it is: "CVPR", "CVPRW-VAND", but not "Journal of Official Statistics". */
export const isAcronym = (v: string): boolean => /^[^\s./\\]+$/.test(v);

/** Whether the acronym of a venue is known, so acronym() has nothing to guess. */
export const hasAcronym = (venue: string): boolean => isAcronym(shortVenue(venue));

/** The acronym for a venue, guessed when no rule gives one. Same as acronym() in tools/organise_pdfs.py. */
export function acronym(venue: string | null | undefined): string {
  const v = shortVenue(venue);
  if (!v || isAcronym(v)) return v;
  // "2023 International Conference on Foo (ICF)" says it itself.
  const given = v.match(/\(([A-Z][A-Za-z&-]*[A-Z])(?:[ '’]*\d{2,4})?\)/)?.[1];
  if (given) return given;
  const words = v
    .replace(/\([^)]*\)/g, " ")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => /^\p{L}/u.test(w) && !/^(of|the|and|on|in|for|a|an|to|with|ieee|acm|cvf|proceedings|proc)$/i.test(w));
  if (words.length > 1) return words.map((w) => w[0].toUpperCase()).join("");
  return words[0] ?? v.replace(/[^\p{L}\p{N}]+/gu, "-");
}
