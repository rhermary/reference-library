// Keeps the database and unsaved changes in sync between this device and OneDrive.
//
// - The last downloaded copy is cached in IndexedDB with its eTag, so reopening
//   the app does not re-download 30+ MB when nothing changed.
// - Unsaved changes are kept in IndexedDB too, so closing the tab loses nothing.
// - Saving uploads with If-Match. If another device saved first, we download
//   its version, re-apply our changes on top, and upload again.

import { get, set, del } from "idb-keyval";
import { Library, type Change } from "./db";
import * as drive from "./onedrive";

interface Cached {
  eTag: string;
  bytes: Uint8Array;
}

const cacheKey = (path: string) => `db:${path}`;
const pendingKey = (path: string) => `pending:${path}`;

export type SyncState = "saved" | "unsaved" | "saving" | "error";

export class Store {
  library!: Library;
  private eTag = "";
  private pending: Change[] = [];
  private saveTimer: number | undefined;
  onState: (state: SyncState, detail?: string) => void = () => {};

  constructor(readonly path: string) {}

  get unsavedCount(): number {
    return this.pending.length;
  }

  /** Open from OneDrive, using the local cache when it is still current. */
  async open(onProgress: (msg: string) => void): Promise<void> {
    onProgress("Checking OneDrive…");
    const remote = await drive.getItem(this.path);
    const cached = await get<Cached>(cacheKey(this.path));
    let bytes: Uint8Array;
    if (cached && cached.eTag === remote.eTag) {
      onProgress("Opening cached copy…");
      bytes = cached.bytes;
    } else {
      onProgress(`Downloading database (${(remote.size / 1e6).toFixed(1)} MB)…`);
      const dl = await drive.download(this.path);
      bytes = dl.bytes;
      await set(cacheKey(this.path), { eTag: dl.item.eTag, bytes } satisfies Cached);
    }
    this.eTag = remote.eTag;
    this.library = await Library.open(bytes);

    this.pending = (await get<Change[]>(pendingKey(this.path))) ?? [];
    for (const change of this.pending) this.library.apply(change);
    this.onState(this.pending.length ? "unsaved" : "saved");
  }

  /** Apply a change now and schedule a save. */
  async change(change: Change): Promise<void> {
    this.library.apply(change);
    this.pending.push(change);
    await set(pendingKey(this.path), this.pending);
    this.onState("unsaved");
    window.clearTimeout(this.saveTimer);
    // Batch quick successive edits into one upload.
    this.saveTimer = window.setTimeout(() => void this.save(), 15_000);
  }

  async save(): Promise<void> {
    window.clearTimeout(this.saveTimer);
    if (!this.pending.length) return;
    this.onState("saving");
    const saving = [...this.pending];
    try {
      let item: drive.DriveItem;
      try {
        item = await drive.upload(this.path, this.library.export(), this.eTag);
      } catch (err) {
        if (!(err instanceof drive.ConflictError)) throw err;
        // Another device saved first: rebase our changes on its version.
        const dl = await drive.download(this.path);
        const fresh = await Library.open(dl.bytes);
        for (const change of this.pending) fresh.apply(change);
        this.library.close();
        this.library = fresh;
        this.eTag = dl.item.eTag;
        item = await drive.upload(this.path, this.library.export(), this.eTag);
      }
      this.eTag = item.eTag;
      // Keep any change made while the upload was running.
      this.pending = this.pending.slice(saving.length);
      await set(cacheKey(this.path), { eTag: item.eTag, bytes: this.library.export() } satisfies Cached);
      if (this.pending.length) await set(pendingKey(this.path), this.pending);
      else await del(pendingKey(this.path));
      this.onState(this.pending.length ? "unsaved" : "saved");
    } catch (err) {
      this.onState("error", (err as Error).message);
    }
  }
}
