// Short venue names ("CVPR", "NeurIPS", "TKDE"), from whatever DBLP, OpenAlex or the
// crawler wrote. The database keeps the original text; the app shows and groups by
// the short name, and uses it for PDF folders.
// The rules live in shared/venues.json, also used by tools/organise_pdfs.py.

import data from "../shared/venues.json";

const RULES = (data.rules as [string, string, string][]).map(
  ([pattern, flags, name]) => [new RegExp(pattern, flags), name] as const,
);

export function shortVenue(venue: string | null | undefined): string {
  const v = (venue ?? "").trim();
  if (!v) return "";
  return RULES.find(([re]) => re.test(v))?.[1] ?? v;
}
