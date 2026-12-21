// Find a paper's details from a DBLP/arXiv/DOI link, an arXiv id, a DOI or a title.
// DBLP is the source of truth (as in the manual workflow). OpenAlex is the
// fallback: DBLP sometimes answers with a bot check instead of data, and the
// arXiv API does not allow calls from web pages, while OpenAlex does.

export interface Candidate {
  title: string;
  authors: string[];
  venue: string;
  year: number;
  /** DBLP record key, e.g. "conf/cvpr/WuZ0S0WZ24". */
  dblpKey?: string;
  doi?: string;
  link: string;
  pdfLink: string;
  source: "dblp" | "openalex";
}

const DBLP = "https://dblp.org";

const ARXIV_ID = /(\d{4}\.\d{4,5})(v\d+)?/;
const DOI = /(10\.\d{4,9}\/[^\s"<>]+)/i;

/** DBLP writes homonyms as "Name 0001" and titles with a final period. */
function cleanAuthor(a: string): string {
  return a.replace(/\s+\d{4}$/, "").trim();
}
function cleanTitle(t: string): string {
  return t.replace(/\.$/, "").trim();
}

function venueName(venue: string): string {
  return venue === "CoRR" ? "arXiv" : venue;
}

async function getJson(url: string): Promise<any> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
  return res.json();
}

export async function searchDblp(query: string, max = 8): Promise<Candidate[]> {
  const data = await getJson(`${DBLP}/search/publ/api?q=${encodeURIComponent(query)}&format=json&h=${max}`);
  const hits: any[] = data?.result?.hits?.hit ?? [];
  return hits.map((h) => {
    const info = h.info;
    const authorsRaw = info.authors?.author ?? [];
    const authors = (Array.isArray(authorsRaw) ? authorsRaw : [authorsRaw]).map((a: any) =>
      cleanAuthor(typeof a === "string" ? a : a.text),
    );
    const ee: string = Array.isArray(info.ee) ? info.ee[0] : info.ee ?? "";
    const arxiv = ee.match(/arxiv\.org\/abs\/(.+)$/)?.[1];
    return {
      title: cleanTitle(info.title ?? ""),
      authors,
      venue: venueName(Array.isArray(info.venue) ? info.venue[0] : info.venue ?? ""),
      year: Number(info.year) || 0,
      dblpKey: info.key,
      doi: info.doi,
      link: ee || info.url || "",
      pdfLink: arxiv ? `https://arxiv.org/pdf/${arxiv}` : "",
      source: "dblp" as const,
    };
  });
}

const OPENALEX = "https://api.openalex.org";
const OA_FIELDS = "select=title,publication_year,primary_location,locations,authorships,doi,ids";

// OpenAlex gives full venue names; map the usual ones to the short names used in the library.
const VENUES: [RegExp, string][] = [
  [/computer vision and pattern recognition/i, "CVPR"],
  [/international conference on computer vision/i, "ICCV"],
  [/european conference on computer vision/i, "ECCV"],
  [/neural information processing systems/i, "NeurIPS"],
  [/international conference on machine learning/i, "ICML"],
  [/learning representations/i, "ICLR"],
  [/aaai conference on artificial intelligence/i, "AAAI"],
  [/international joint conference on artificial intelligence/i, "IJCAI"],
  [/knowledge discovery (and|&) data mining/i, "KDD"],
  [/winter conference on applications of computer vision/i, "WACV"],
  [/international conference on pattern recognition/i, "ICPR"],
  [/very large data bases|vldb/i, "VLDB"],
  [/pattern analysis and machine intelligence/i, "TPAMI"],
  [/knowledge and data engineering/i, "TKDE"],
  [/conference on robot learning/i, "CoRL"],
  [/^arxiv/i, "arXiv"],
];

function shortVenue(name: string): string {
  return VENUES.find(([re]) => re.test(name))?.[1] ?? name;
}

function fromOpenAlex(w: any): Candidate {
  const loc = w.primary_location ?? {};
  const arxivUrl: string | undefined = w.ids?.arxiv;
  const pdf = loc.pdf_url || (w.locations ?? []).find((l: any) => l.pdf_url)?.pdf_url || "";
  return {
    title: (w.title ?? "").trim(),
    authors: (w.authorships ?? []).map((a: any) => a.author?.display_name ?? "").filter(Boolean),
    venue: shortVenue(loc.source?.display_name ?? ""),
    year: w.publication_year ?? 0,
    doi: w.doi?.replace("https://doi.org/", ""),
    link: loc.landing_page_url || arxivUrl || w.doi || "",
    pdfLink: pdf,
    source: "openalex",
  };
}

export async function searchOpenAlex(query: string, max = 8): Promise<Candidate[]> {
  const data = await getJson(`${OPENALEX}/works?search=${encodeURIComponent(query)}&per_page=${max}&${OA_FIELDS}`);
  return (data.results ?? []).map(fromOpenAlex);
}

async function openAlexByDoi(doi: string): Promise<Candidate> {
  return fromOpenAlex(await getJson(`${OPENALEX}/works/doi:${encodeURIComponent(doi)}?${OA_FIELDS}`));
}

async function searchDblpChecked(query: string): Promise<Candidate[]> {
  try {
    return await searchDblp(query);
  } catch {
    // Bot check (HTML instead of JSON), blocked by the browser, or down.
    return [];
  }
}

/**
 * Turn whatever was pasted into candidates, best first. Published versions are
 * preferred over arXiv preprints of the same paper.
 */
export async function lookup(input: string): Promise<Candidate[]> {
  const q = input.trim();
  if (!q) return [];

  const dblpRec = q.match(/dblp\.org\/rec\/([^?#]+?)(\.html|\.bib)?$/)?.[1];
  if (dblpRec) {
    const hits = await searchDblpChecked(dblpRec.split("/").pop()!);
    const exact = hits.filter((h) => h.dblpKey === dblpRec);
    if (exact.length) return exact;
  }

  // An arXiv id or a DOI: get the title first (arXiv papers have DOIs 10.48550/arXiv.<id>).
  let seed: Candidate | null = null;
  const arxiv = /arxiv/i.test(q) || /^\d{4}\.\d{4,5}(v\d+)?$/.test(q) ? q.match(ARXIV_ID)?.[1] : undefined;
  const doi = arxiv ? `10.48550/arXiv.${arxiv}` : q.match(DOI)?.[1];
  if (doi) seed = await openAlexByDoi(doi).catch(() => null);

  const query = seed?.title ?? q;
  let hits = await searchDblpChecked(query);
  if (!hits.length) hits = await searchOpenAlex(query).catch(() => []);
  if (!hits.length && !seed) throw new Error("DBLP and OpenAlex found nothing or could not be reached");

  // Keep hits whose title matches the seed.
  if (seed) {
    const same = hits.filter((h) => norm(h.title) === norm(seed!.title));
    hits = same.length ? same : [seed, ...hits];
  }
  // Versions of the same paper share links: a published version often lacks the PDF its preprint has.
  for (const h of hits) {
    if (!h.pdfLink) h.pdfLink = hits.find((o) => o.pdfLink && norm(o.title) === norm(h.title))?.pdfLink ?? "";
  }
  // Published versions first, then arXiv preprints, then entries without a venue.
  const rank = (c: Candidate) => (!c.venue ? 2 : c.venue === "arXiv" ? 1 : 0);
  return hits.sort((a, b) => rank(a) - rank(b));
}

const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]/g, "");

/** A BibTeX entry for a reference, with the library's citekey. */
export function toBibtex(a: {
  citekey: string;
  title: string;
  authors: string[];
  venue: string;
  year: number | string;
  link?: string;
}): string {
  const isJournal = /trans\.|journal|j\.|access|letters/i.test(a.venue);
  const type = a.venue === "arXiv" ? "misc" : isJournal ? "article" : "inproceedings";
  const field = type === "article" ? "journal" : type === "misc" ? "howpublished" : "booktitle";
  const lines = [
    `@${type}{${a.citekey},`,
    `  author = {${a.authors.join(" and ")}},`,
    `  title = {${a.title}},`,
    `  ${field} = {${a.venue}},`,
    `  year = {${a.year}},`,
  ];
  if (a.link) lines.push(`  url = {${a.link}},`);
  lines.push("}");
  return lines.join("\n");
}

/** The folder a paper's PDF goes in: PDFs/<VENUE>-<YEAR>. */
export function pdfFolderFor(venue: string | null, year: number | null, root = "PDFs"): string {
  const v = (venue || "Other").replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim();
  return `${root}/${v}-${year || "unknown"}`;
}

/**
 * Turn a PDF file name into something to search with:
 * "NeurIPS-2021-autoformer-decomposition-...-Paper" -> "autoformer decomposition ..."
 * "2403.07300v2" stays an arXiv id.
 */
export function queryFromFileName(name: string): string {
  const base = name.split("/").pop()!.replace(/\.pdf$/i, "");
  if (ARXIV_ID.test(base) && /^\d{4}\.\d{4,5}(v\d+)?$/.test(base)) return base;
  return base
    .replace(/^[A-Za-z]+-\d{4}-/, "") // venue-year prefix
    .replace(/^\d+_/, "") // OpenReview-style number prefix
    .replace(/-Paper(-Conference)?$/i, "")
    .replace(/[_-]+/g, " ")
    .trim();
}
