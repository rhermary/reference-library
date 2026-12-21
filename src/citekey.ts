// Citekeys in the Better BibTeX pattern used throughout the library:
//   auth(0, 1).capitalize + year + title.select(1, 1).capitalize + title.abbr.select(2, 2).capitalize
// e.g. "Open-Vocabulary Video Anomaly Detection", Peng Wu, 2024 -> Wu2024OpenVocabularyVA

// Greek letters are transliterated to their first Latin letter, like unidecode.
const GREEK: Record<string, string> = {
  α: "a", β: "b", γ: "g", δ: "d", ε: "", ϵ: "", ζ: "z", η: "e", θ: "t", ι: "i", κ: "k", λ: "l",
  μ: "m", ν: "n", ξ: "x", ο: "o", π: "p", ρ: "r", σ: "s", τ: "t", υ: "u", φ: "ph", ϕ: "ph",
  χ: "c", ψ: "ps", ω: "o",
};
// Latin letters that do not decompose into a base letter + accent.
const LATIN: Record<string, string> = {
  ł: "l", Ł: "L", ø: "o", Ø: "O", ı: "i", đ: "d", Đ: "D", æ: "ae", Æ: "Ae", œ: "oe", ß: "ss", þ: "th",
};

/** Strip accents and anything that is not an ASCII letter. */
function letters(s: string): string {
  return s
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[łŁøØıđĐæÆœßþ]/g, (c) => LATIN[c])
    .replace(/[α-ωϵϕΑ-Ω]/g, (c) => {
      const t = GREEK[c.toLowerCase()] ?? "";
      return c === c.toLowerCase() ? t : t.toUpperCase();
    })
    .replace(/[^A-Za-z]/g, "");
}

function capitalize(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Last name of an author written "First Last", "Last, First" or DBLP's "First Last 0001". */
export function lastName(author: string): string {
  const a = author.trim().replace(/\s+\d{4}$/, "");
  if (a.includes(",")) return a.split(",")[0].trim();
  const parts = a.split(/\s+/);
  return parts[parts.length - 1] ?? "";
}

export function makeCitekey(firstAuthor: string, year: number | string, title: string): string {
  const words = title
    .split(/\s+/)
    .map(letters)
    .filter(Boolean);
  // The first title word keeps its own casing ("pTSE", "gSDF").
  const first = words[0] ?? "";
  const abbr = words
    .slice(1, 3)
    .map((w) => w.charAt(0).toUpperCase())
    .join("");
  // "GUOJUN XIONG" -> "Xiong", "Macias-Fassio" -> "MaciasFassio".
  const author = lastName(firstAuthor)
    .split(/[-'’]/)
    .map((part) => capitalize(letters(part).toLowerCase()))
    .join("");
  return `${author}${year}${first}${abbr}`;
}

/** Add a, b, c… until the key is not taken, like Better BibTeX does. */
export function uniqueCitekey(key: string, taken: (k: string) => boolean): string {
  if (!taken(key)) return key;
  for (const suffix of "abcdefghijklmnopqrstuvwxyz") {
    if (!taken(key + suffix)) return key + suffix;
  }
  return key + Date.now();
}
