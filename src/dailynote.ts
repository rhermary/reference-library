// The note of a day, plain Markdown like Obsidian's daily notes (see pages.ts for where it is).
// The file is only made once something is written.

import { localDay, utc } from "./dates";
import { PageNote, type PageOptions } from "./pagenote";
import { dailies, dailyPath } from "./pages";

export const dayText = (d: string): string =>
  new Date(utc(d)).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: d.slice(0, 4) === localDay().slice(0, 4) ? undefined : "numeric", timeZone: "UTC" });

export class DailyNote extends PageNote {
  day: string | null = null;
  /** The day it was when the note was opened: at midnight, today's note becomes another one. */
  private opened = "";

  constructor(
    root: HTMLElement,
    options: PageOptions,
    private onDay: (day: string) => void = () => {},
  ) {
    super(root, {
      ...options,
      tools: `<button class="small ghost" data-step="-1" title="Previous note" aria-label="Previous daily note">‹</button>
        <button class="small ghost" data-step="1" title="Next note" aria-label="Next daily note">›</button>
        <button class="small ghost" data-own-tab title="Keep this day open in a tab of its own">Open in a tab</button>`,
    });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && this.day && this.opened !== localDay() && this.day === this.opened) void this.open(localDay());
    });
  }

  /** Show the note of today, unless one is open already. */
  start(): void {
    if (!this.day) void this.open(localDay());
  }

  async open(day: string): Promise<void> {
    const saved = this.close();
    this.day = day;
    this.opened = localDay();
    const title = day === this.opened ? "Today’s note" : dayText(day);
    this.part("h3").textContent = title;
    this.onDay(day);
    // Saved first: its file may be moved to where dailies are now.
    await saved;
    const path = await dailyPath(day);
    if (this.day === day) await this.openPath(path, title, day === this.opened);
  }

  /** Leave the page the note is on. */
  leave(): Promise<void> {
    const saved = this.close();
    this.day = null;
    return saved;
  }

  protected override async onClick(e: Event): Promise<void> {
    const step = (e.target as HTMLElement).closest<HTMLElement>("[data-step]")?.dataset.step;
    if (step && this.day) {
      // From one written day to the next; today is one of them.
      const { day } = this;
      const days = [...new Set([...dailies().keys(), localDay()])].sort();
      const to = step === "1" ? days.find((d) => d > day) : days.reverse().find((d) => d < day);
      return to ? this.open(to) : undefined;
    }
    return super.onClick(e);
  }
}
