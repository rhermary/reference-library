// Keeps the database and the app's changes in sync between this device and OneDrive.
//
// - The reference database (30+ MB) is only read. It is cached in IndexedDB with
//   its eTag and downloaded again only when it was replaced, e.g. after a crawl.
// - When both files are on this device already, the library opens from them at once,
//   and OneDrive is asked afterwards whether one of them changed (see check()).
// - Changes made in the app are saved in a small file next to it (see changes.ts)
//   and applied on top of the database when it is opened.
// - Unsaved changes are kept in IndexedDB, so closing the tab loses nothing.
// - Saving uploads the small file with If-Match. If another device saved first,
//   we download its changes, add ours after them, and upload again.

import { get, set, del } from "./cache";
import { changesPath, compact, decodeChanges, encodeChanges } from "./changes";
import { Library, type Change } from "./db";
import * as drive from "./drive";

interface Cached {
  eTag: string;
  bytes: Uint8Array;
}

/** The changes file as last seen on OneDrive. */
interface CachedChanges {
  eTag: string | undefined;
  changes: Change[];
}

const cacheKey = (path: string) => `db:${path}`;
// Starts with "db:" too: neither is kept when working in a folder (see cache.ts).
const changesKey = (path: string) => `db:${path}:changes`;
const pendingKey = (path: string) => `pending:${path}`;

/** Quick successive edits are saved together. */
const SAVE_DELAY = 5_000;
const MAX_ATTEMPTS = 4;

export type SyncState = "saved" | "unsaved" | "saving" | "error" | "checking" | "offline";

/** Forget the changes kept on this device, so that the next start waits for OneDrive. */
export const forgetChanges = (path: string): Promise<void> => del(changesKey(path));

/** Decompress gzip data; anything else is returned as is. */
async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
  const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export class Store {
  library!: Library;
  /** The changes file as last seen on OneDrive; no eTag when it doesn't exist yet. */
  private saved: Change[] = [];
  private eTag: string | undefined;
  private pending: Change[] = [];
  private saveTimer: number | undefined;
  private running: Promise<void> | null = null;
  private readonly changesFile: string;
  /** Version of the database that is open, when it came from this device. */
  private openedFrom: string | undefined;
  /** The database on OneDrive is newer than the one kept here. The changes made for one are not kept with the other. */
  private outdated = false;
  /** Opened from this device, and OneDrive was not reached yet. */
  unchecked = false;
  /** Settles (never fails) once the changes of other devices are in; null when there is nothing to wait for. */
  checking: Promise<void> | null = null;
  onState: (state: SyncState, detail?: string) => void = () => {};
  /** Something from another device or a crawl was added to the open library. */
  onUpdate: () => void = () => {};

  constructor(readonly path: string) {
    this.changesFile = changesPath(path);
  }

  get unsavedCount(): number {
    return this.pending.length;
  }

  /** Open the copy kept on this device if there is one (check() must follow), or else from OneDrive. */
  async open(onProgress: (msg: string) => void): Promise<void> {
    if (await this.openCached()) return;
    onProgress(`Checking ${drive.place}…`);
    const [bytes] = await Promise.all([this.loadDatabase(onProgress), this.loadChanges()]);
    onProgress("Opening the library…");
    this.library = await Library.open(bytes);
    this.pending = (await get<Change[]>(pendingKey(this.path))) ?? [];
    for (const change of [...this.saved, ...this.pending]) this.library.apply(change);
    await this.keepChanges();
    this.onState(this.pending.length ? "unsaved" : "saved");
    // Left over from a session closed before it could save.
    if (this.pending.length) void this.save();
  }

  private async openCached(): Promise<boolean> {
    try {
      const [db, kept] = await Promise.all([get<Cached>(cacheKey(this.path)), get<CachedChanges>(changesKey(this.path))]);
      if (!db || !kept) return false;
      const library = await Library.open(db.bytes);
      this.pending = (await get<Change[]>(pendingKey(this.path))) ?? [];
      for (const change of [...kept.changes, ...this.pending]) library.apply(change);
      this.library = library;
      this.saved = kept.changes;
      this.eTag = kept.eTag;
      this.openedFrom = db.eTag;
      this.unchecked = true;
      return true;
    } catch (err) {
      console.error("The copy on this device could not be opened", err);
      return false;
    }
  }

  /** After opening from this device: bring in what changed on OneDrive since. */
  async check(): Promise<void> {
    if (!this.unchecked || this.checking) return;
    this.onState("checking");
    // Asked at the same time, so that the changes are never kept with a database they were not made for.
    const remote = this.findDatabase();
    let failure: Error | undefined;
    this.checking = Promise.all([this.checkChanges(), remote])
      .then(([, item]) => {
        this.outdated = item.eTag !== this.openedFrom;
        this.unchecked = false;
        return this.keepChanges();
      })
      .catch((err) => void (failure = err as Error))
      .finally(() => (this.checking = null));
    await this.checking;
    try {
      if (failure) throw failure;
      if (this.outdated) await this.replaceDatabase(await remote);
    } catch (err) {
      this.unchecked = true;
      if (!this.running) this.onState("offline", (err as Error).message);
      return;
    }
    if (this.running) return;
    this.onState(this.pending.length ? "unsaved" : "saved");
    // Left over from a session closed before it could save.
    if (this.pending.length) void this.save();
  }

  private async checkChanges(): Promise<void> {
    if (!(await this.loadChanges(this.eTag))) return;
    for (const change of [...this.saved, ...this.pending]) this.library.apply(change);
    this.onUpdate();
  }

  /** The database was replaced, e.g. after a crawl: use the new one from now on. */
  private async replaceDatabase(remote: drive.DriveItem): Promise<void> {
    const bytes = await this.fetchDatabase(remote);
    const library = await Library.open(bytes);
    // Nothing else can run from here to the end of the swap, so no change made meanwhile is missed.
    for (const change of [...this.saved, ...this.pending]) library.apply(change);
    library.version += this.library.version + 1;
    this.library = library;
    this.openedFrom = remote.eTag;
    this.outdated = false;
    this.onUpdate();
    await this.keepChanges();
  }

  /** Keep the changes for the next start. Without them it only takes longer. */
  private async keepChanges(): Promise<void> {
    if (this.outdated || this.unchecked) return;
    await set(changesKey(this.path), { eTag: this.eTag, changes: this.saved } satisfies CachedChanges).catch(() => undefined);
  }

  private async loadDatabase(onProgress: (msg: string) => void): Promise<Uint8Array> {
    const remote = await this.findDatabase();
    const cached = await get<Cached>(cacheKey(this.path));
    if (cached && cached.eTag === remote.eTag) {
      onProgress("Opening the library…");
      return cached.bytes;
    }
    onProgress(`Downloading database (${(remote.size / 1e6).toFixed(1)} MB)…`);
    return this.fetchDatabase(remote);
  }

  private async fetchDatabase(remote: drive.DriveItem): Promise<Uint8Array> {
    const bytes = await gunzip(await drive.downloadById(remote.id));
    await set(cacheKey(this.path), { eTag: remote.eTag, bytes } satisfies Cached);
    return bytes;
  }

  /** The database, or its compressed copy (<name>.gz) when that one is newer. */
  private async findDatabase(): Promise<drive.DriveItem> {
    if (/\.gz$/i.test(this.path)) return drive.getItem(this.path);
    const [plain, gz] = await Promise.all([drive.getItemOrNull(this.path), drive.getItemOrNull(`${this.path}.gz`)]);
    if (plain && gz) return Date.parse(gz.lastModifiedDateTime) > Date.parse(plain.lastModifiedDateTime) ? gz : plain;
    // With neither, ask again so the user sees OneDrive's own error.
    return plain ?? gz ?? drive.getItem(this.path);
  }

  /** Read the changes file, unless it is still the version `known`. Returns whether it was read. */
  private async loadChanges(known?: string): Promise<boolean> {
    const item = await drive.getItemOrNull(this.changesFile);
    if (known && item?.eTag === known) return false;
    let saved: Change[] = [];
    if (item) {
      const check = (bytes: Uint8Array) => void (saved = decodeChanges(bytes, this.changesFile));
      try {
        await drive.downloadById(item.id, check);
      } catch (err) {
        throw new Error(`${(err as Error).message} | Size in ${drive.place}: ${item.size} bytes. Nothing was overwritten.`);
      }
    }
    this.saved = saved;
    this.eTag = item?.eTag;
    return true;
  }

  /** Apply a change now and schedule a save. */
  async change(change: Change): Promise<void> {
    this.library.apply(change);
    this.pending.push(change);
    await set(pendingKey(this.path), this.pending);
    this.onState("unsaved");
    this.schedule();
  }

  private schedule(): void {
    window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => void this.save(), SAVE_DELAY);
  }

  /** Save now. Only one save runs at a time; changes made meanwhile are saved right after. */
  save(): Promise<void> {
    window.clearTimeout(this.saveTimer);
    if (!this.pending.length) return this.running ?? Promise.resolve();
    this.running ??= this.upload().finally(() => (this.running = null));
    return this.running;
  }

  private async upload(): Promise<void> {
    this.onState("saving");
    // It would put back the version of the changes file from before this save.
    await this.checking;
    try {
      const count = this.pending.length;
      const saving = this.pending.slice(0, count);
      for (let attempt = 1; ; attempt++) {
        const merged = compact([...this.saved, ...saving]);
        try {
          const item = await drive.upload(this.changesFile, encodeChanges(merged), this.eTag ?? "new");
          this.saved = merged;
          this.eTag = item.eTag;
          break;
        } catch (err) {
          if (!(err instanceof drive.ConflictError) || attempt === MAX_ATTEMPTS) throw err;
          // Another device saved first: take its changes, with ours on top.
          await this.loadChanges();
          for (const change of [...this.saved, ...this.pending]) this.library.apply(change);
        }
      }
      // Keep any change made while the upload was running.
      this.pending = this.pending.slice(count);
      await this.keepChanges();
      if (this.pending.length) await set(pendingKey(this.path), this.pending);
      else await del(pendingKey(this.path));
      this.onState(this.pending.length ? "unsaved" : "saved");
      if (this.pending.length) this.schedule();
    } catch (err) {
      this.onState("error", (err as Error).message);
    }
  }
}
