// User settings, kept in the browser (localStorage) on each device.

export interface Settings {
  /** Application (client) ID of the Microsoft Entra app registration. */
  clientId: string;
  /** Path of the database inside OneDrive, e.g. "Research/Library/overview.sqlite". */
  dbPath: string;
  /** Folder holding the PDFs, named <citekey>.pdf. */
  pdfFolder: string;
}

const KEY = "reference-library:settings";

const DEFAULTS: Settings = {
  clientId: import.meta.env.VITE_MS_CLIENT_ID ?? "",
  dbPath: "database.sqlite",
  pdfFolder: "PDFs",
};

export function loadSettings(): Settings {
  try {
    const stored = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    // Empty values fall back to the defaults.
    return {
      clientId: stored.clientId || DEFAULTS.clientId,
      dbPath: stored.dbPath || DEFAULTS.dbPath,
      pdfFolder: stored.pdfFolder || DEFAULTS.pdfFolder,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveSettings(settings: Settings): void {
  localStorage.setItem(KEY, JSON.stringify(settings));
}

/** Normalise a user-typed OneDrive path: no leading/trailing slashes. */
export function cleanPath(path: string): string {
  return path.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
}
