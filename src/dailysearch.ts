// Finding a daily note by its date, by its words, or both: "sept 2024", "18/09/2024", "monday gan".

import { addDays, localDay, utc } from "./dates";
import { dailies, dayOf, excerpt, hasWords, nameOf, pageText, wordsOf, type Hit } from "./pages";

export interface DailyHit extends Hit {
  day: string;
}

/** Names in English and in the language of the browser. */
const names = (day: string, options: Intl.DateTimeFormatOptions): string[] =>
  ["en-GB", undefined].map((l) => new Date(utc(day)).toLocaleDateString(l, { ...options, timeZone: "UTC" }).toLowerCase().replace(/\.$/, ""));
const MONTHS = Array.from({ length: 12 }, (_, m) => names(`2024-${String(m + 1).padStart(2, "0")}-01`, { month: "long" }));
/** The first of January 2024 is a Monday. */
const WEEKDAYS = Array.from({ length: 7 }, (_, d) => names(addDays("2024-01-01", d), { weekday: "long" }));

/** Words of a query, with dates written one way: 18.9.2024 is 18/9/2024, 18th is 18. */
const readWords = (query: string) => wordsOf(query.replace(/,/g, " ")).map((w) => (/^[\d./]+$/.test(w) ? w.replace(/\./g, "/") : w.replace(/^(\d{1,2})(st|nd|rd|th)$/, "$1")));

const begins = (list: string[], w: string) => w.length > 2 && list.some((n) => n.startsWith(w));

function isAbout(day: string, w: string): boolean {
  const [y, m, d] = day.split("-");
  if (/^\d{1,2}$/.test(w)) return Number(w) === Number(d);
  if (/^\d{4}$/.test(w)) return w === y;
  // 2024-09, 24-09-18: as in the names of the files.
  if (/^\d+-[\d-]*$/.test(w)) return day.startsWith(w) || day.slice(2).startsWith(w);
  if (/^\d+\/[\d/]*$/.test(w)) {
    const parts = w.split("/").filter(Boolean).map(Number);
    const year = (n: number) => n === Number(y) || n === Number(y.slice(2));
    if (parts.length === 2) return (parts[0] === Number(d) && parts[1] === Number(m)) || (parts[0] === Number(m) && parts[1] === Number(y));
    return parts.length === 3 && parts[0] === Number(d) && parts[1] === Number(m) && year(parts[2]);
  }
  return begins(MONTHS[Number(m) - 1], w) || begins(WEEKDAYS[(new Date(utc(day)).getUTCDay() + 6) % 7], w);
}

/** Every word is about the date or is in the note. Those found by their date alone come first, then the newest. */
export function searchDailies(query: string): DailyHit[] {
  const words = readWords(query);
  const found: (DailyHit & { byDate: boolean })[] = [];
  for (const [day, path] of dailies()) {
    const rest = words.filter((w) => !isAbout(day, w));
    const text = pageText(path);
    if (rest.length && !hasWords(`${nameOf(path)}\n${text}`, rest)) continue;
    found.push({ day, path, snippet: excerpt(text, rest), byDate: !rest.length });
  }
  return found.sort((a, b) => Number(b.byDate) - Number(a.byDate) || b.day.localeCompare(a.day));
}

/** The one day a query stands for, if it does: "18 sept 2024", "18/09/2024", "yesterday". Without a year, the last one there was. */
export function dayTyped(query: string): string | null {
  const words = readWords(query);
  const today = localDay();
  if (words.length === 1) {
    const [w] = words;
    if (w === "today") return today;
    if (w === "yesterday") return addDays(today, -1);
    if (dayOf(w)) return dayOf(w);
  }
  let [d, m, y] = [0, 0, 0];
  const parts = words.length === 1 ? words[0].split("/") : words;
  for (const [i, p] of parts.entries()) {
    const month = MONTHS.findIndex((list) => begins(list, p)) + 1;
    if (month && !m) m = month;
    else if (/^\d{4}$/.test(p) && !y) y = Number(p);
    else if (/^\d{1,2}$/.test(p) && !d) d = Number(p);
    else if (/^\d{1,2}$/.test(p) && words.length === 1 && i === 1) m = Number(p);
    else if (/^\d{2}$/.test(p) && words.length === 1 && i === 2) y = 2000 + Number(p);
    else return null;
  }
  if (!d || !m) return null;
  const at = (year: number) => `${year}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const day = at(y || (at(Number(today.slice(0, 4))) > today ? Number(today.slice(0, 4)) - 1 : Number(today.slice(0, 4))));
  // Not the 31st of June.
  return !Number.isNaN(utc(day)) && new Date(utc(day)).toISOString().startsWith(day) ? day : null;
}
