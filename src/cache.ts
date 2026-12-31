// This device's cache (IndexedDB). A local folder gets a cache of its own, so its
// unsaved changes and notes never mix with the ones from OneDrive.

import * as idb from "idb-keyval";

let store: idb.UseStore | undefined;

export function useFolderCache(folderId: string): void {
  store = idb.createStore(`reference-library-folder-${folderId}`, "keyval");
}

export const get = <T>(key: string): Promise<T | undefined> => idb.get<T>(key, store);
export const del = (key: string): Promise<void> => idb.del(key, store);

export async function set(key: string, value: unknown): Promise<void> {
  // The database and PDFs are already on this device when working in a folder.
  if (store && /^(db|pdf|file):/.test(key)) return;
  await idb.set(key, value, store);
}
