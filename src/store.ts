// Keeps the database and the app's changes in sync between this device and OneDrive.
//
// - The reference database (30+ MB) is only read. It is cached in IndexedDB with
//   its eTag and downloaded again only when it was replaced, e.g. after a crawl.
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

const cacheKey = (path: string) => `db:${path}`;
const pendingKey = (path: string) => `pending:${path}`;

/** Quick successive edits are saved together. */
const SAVE_DELAY = 5_000;
const MAX_ATTEMPTS = 4;

export type SyncState = "saved" | "unsaved" | "saving" | "error";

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
  onState: (state: SyncState, detail?: string) => void = () => {};

  constructor(readonly path: string) {
    this.changesFile = changesPath(path);
  }

  get unsavedCount(): number {
    return this.pending.length;
  }

  /** Open from OneDrive, using the local copy of the database when it is still current. */
  async open(onProgress: (msg: string) => void): Promise<void> {
    onProgress(`Checking ${drive.place}…`);
    const [bytes] = await Promise.all([this.loadDatabase(onProgress), this.loadChanges()]);
    onProgress("Opening the library…");
    this.library = await Library.open(bytes);
    this.pending = (await get<Change[]>(pendingKey(this.path))) ?? [];
    for (const change of [...this.saved, ...this.pending]) this.library.apply(change);
    this.onState(this.pending.length ? "unsaved" : "saved");
    // Left over from a session closed before it could save.
    if (this.pending.length) void this.save();
  }

  private async loadDatabase(onProgress: (msg: string) => void): Promise<Uint8Array> {
    const remote = await this.findDatabase();
    const cached = await get<Cached>(cacheKey(this.path));
    if (cached && cached.eTag === remote.eTag) {
      onProgress("Opening the library…");
      return cached.bytes;
    }
    onProgress(`Downloading database (${(remote.size / 1e6).toFixed(1)} MB)…`);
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

  private async loadChanges(): Promise<void> {
    const item = await drive.getItemOrNull(this.changesFile);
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
      if (this.pending.length) await set(pendingKey(this.path), this.pending);
      else await del(pendingKey(this.path));
      this.onState(this.pending.length ? "unsaved" : "saved");
      if (this.pending.length) this.schedule();
    } catch (err) {
      this.onState("error", (err as Error).message);
    }
  }
}
