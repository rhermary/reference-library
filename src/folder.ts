// A folder on this computer laid out like the OneDrive app folder (database, PDFs,
// Notes, Maps), with the same functions as onedrive.ts. Uses the File System Access
// API, which Chrome and Edge have and Safari and Firefox don't.

import { get, set } from "idb-keyval";
import { ConflictError, type DriveItem, type FileEntry } from "./onedrive";

interface KnownFolder {
  id: string;
  handle: FileSystemDirectoryHandle;
}

// Not in TypeScript's DOM types yet.
type WithPermission = FileSystemDirectoryHandle & {
  queryPermission(o: { mode: "readwrite" }): Promise<PermissionState>;
  requestPermission(o: { mode: "readwrite" }): Promise<PermissionState>;
};
type Picker = { showDirectoryPicker(o: { id: string; mode: "readwrite" }): Promise<FileSystemDirectoryHandle> };

const FOLDERS_KEY = "folders";
const CURRENT_KEY = "reference-library:folder";

export const foldersSupported = "showDirectoryPicker" in window;

let root: FileSystemDirectoryHandle;

export function setRoot(handle: FileSystemDirectoryHandle): void {
  root = handle;
}

// ---------- Choosing the folder ----------

/** Ask for a folder and remember it. Returns null if the user cancels. */
export async function pickFolder(): Promise<KnownFolder | null> {
  let handle: FileSystemDirectoryHandle;
  try {
    handle = await (window as unknown as Picker).showDirectoryPicker({ id: "reference-library", mode: "readwrite" });
  } catch (err) {
    if ((err as Error).name === "AbortError") return null;
    throw err;
  }
  const known = (await get<KnownFolder[]>(FOLDERS_KEY)) ?? [];
  let folder: KnownFolder | undefined;
  for (const k of known) if (await k.handle.isSameEntry(handle)) folder = k;
  if (!folder) {
    folder = { id: crypto.randomUUID(), handle };
    await set(FOLDERS_KEY, [...known, folder]);
  }
  return folder;
}

/** The folder to work in, or null to use OneDrive. */
export async function currentFolder(): Promise<KnownFolder | null> {
  const id = localStorage.getItem(CURRENT_KEY);
  if (!id || !foldersSupported) return null;
  return ((await get<KnownFolder[]>(FOLDERS_KEY)) ?? []).find((f) => f.id === id) ?? null;
}

export function setCurrentFolder(id: string | null): void {
  if (id) localStorage.setItem(CURRENT_KEY, id);
  else localStorage.removeItem(CURRENT_KEY);
}

/** Whether the browser lets us use the folder. Asking is only possible from a click. */
export async function hasAccess(handle: FileSystemDirectoryHandle, ask: boolean): Promise<boolean> {
  const h = handle as WithPermission;
  if ((await h.queryPermission({ mode: "readwrite" })) === "granted") return true;
  return ask && (await h.requestPermission({ mode: "readwrite" })) === "granted";
}

// ---------- Files (same behaviour and error codes as onedrive.ts) ----------

const split = (path: string) => path.split("/").filter(Boolean);
const notFound = (path: string) => new Error(`"${path}" is not in the folder "${root.name}" (404)`);
const isMissing = (err: unknown) => ["NotFoundError", "TypeMismatchError"].includes((err as Error).name);

async function dir(path: string, create = false): Promise<FileSystemDirectoryHandle> {
  let d = root;
  try {
    for (const name of split(path)) d = await d.getDirectoryHandle(name, { create });
  } catch (err) {
    throw isMissing(err) ? notFound(path) : err;
  }
  return d;
}

function parts(path: string): [folder: string, name: string] {
  const p = split(path);
  return [p.slice(0, -1).join("/"), p[p.length - 1]];
}

async function fileHandle(path: string): Promise<FileSystemFileHandle> {
  const [folder, name] = parts(path);
  const d = await dir(folder);
  try {
    return await d.getFileHandle(name);
  } catch (err) {
    throw isMissing(err) ? notFound(path) : err;
  }
}

/** Files are identified by their path, and their version by date and size. */
async function describe(path: string, handle: FileSystemFileHandle): Promise<DriveItem> {
  const f = await handle.getFile();
  return {
    id: path,
    name: f.name,
    eTag: `${f.lastModified}-${f.size}`,
    size: f.size,
    lastModifiedDateTime: new Date(f.lastModified).toISOString(),
    webUrl: "",
  };
}

export async function getItem(path: string): Promise<DriveItem> {
  return describe(path, await fileHandle(path));
}

export async function downloadById(id: string, check?: (bytes: Uint8Array) => void): Promise<Uint8Array> {
  const f = await (await fileHandle(id)).getFile();
  const bytes = new Uint8Array(await f.arrayBuffer());
  check?.(bytes);
  return bytes;
}

export async function upload(path: string, bytes: Uint8Array, ifMatch?: string): Promise<DriveItem> {
  if (ifMatch) {
    let current: string | undefined;
    try {
      current = (await getItem(path)).eTag;
    } catch (err) {
      if (!String((err as Error).message).includes("(404)")) throw err;
    }
    if (current !== (ifMatch === "new" ? undefined : ifMatch)) throw new ConflictError();
  }
  const [folder, name] = parts(path);
  const handle = await (await dir(folder, true)).getFileHandle(name, { create: true });
  // The browser writes to a temporary file and swaps it in on close().
  const out = await handle.createWritable();
  try {
    await out.write(bytes as Uint8Array<ArrayBuffer>);
  } catch (err) {
    await out.abort();
    throw err;
  }
  await out.close();
  return describe(path, handle);
}

/** Move and/or rename a file. Fails rather than overwrite an existing file. */
export async function moveItem(id: string, folderPath: string, name: string): Promise<DriveItem> {
  const target = `${folderPath}/${name}`;
  const source = await fileHandle(id);
  const folder = await dir(folderPath, true);
  const existing = await folder.getFileHandle(name).catch(() => null);
  if (existing) {
    if (await existing.isSameEntry(source)) return describe(target, existing);
    throw new Error(`"${target}" already exists (409)`);
  }
  const { size } = await source.getFile();
  const moved = await upload(target, await downloadById(id));
  // Only remove the original once the copy is complete.
  if (moved.size !== size) throw new Error(`"${id}" could not be copied completely`);
  await removeItem(id);
  return moved;
}

/** There are no ready-made pictures in a folder. */
export const thumbnail = async (_id: string): Promise<string | null> => null;

/** Delete a file, for good. */
export async function removeItem(id: string): Promise<void> {
  const [folder, name] = parts(id);
  await (await dir(folder)).removeEntry(name);
}

/** Everything in a folder, skipping hidden files and the browser's own temporary ones. */
async function* entries(d: FileSystemDirectoryHandle): AsyncGenerator<[string, FileSystemHandle]> {
  for await (const [name, handle] of (d as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries()) {
    if (!name.startsWith(".") && !name.endsWith(".crswap")) yield [name, handle];
  }
}

export async function listPdfs(onProgress?: (n: number) => void): Promise<FileEntry[]> {
  const out: FileEntry[] = [];
  const walk = async (d: FileSystemDirectoryHandle, prefix: string): Promise<void> => {
    for await (const [name, handle] of entries(d)) {
      const path = prefix + name;
      if (handle.kind === "directory") await walk(handle as FileSystemDirectoryHandle, `${path}/`);
      else if (/\.pdf$/i.test(name)) {
        out.push({ id: path, name, path, webUrl: "" });
        if (out.length % 100 === 0) onProgress?.(out.length);
      }
    }
  };
  await walk(root, "");
  return out;
}

export async function listFolder(path: string, depth = 0): Promise<(FileEntry & { lastModified: string })[]> {
  const out: (FileEntry & { lastModified: string })[] = [];
  let d: FileSystemDirectoryHandle;
  try {
    d = await dir(path);
  } catch (err) {
    if (String((err as Error).message).includes("(404)")) return [];
    throw err;
  }
  for await (const [name, handle] of entries(d)) {
    const child = `${path}/${name}`;
    if (handle.kind === "file") {
      const item = await describe(child, handle as FileSystemFileHandle);
      out.push({ id: child, name, path: child, webUrl: "", lastModified: item.lastModifiedDateTime });
    } else if (depth > 0) out.push(...(await listFolder(child, depth - 1)));
  }
  return out;
}

export async function listFolders(path: string): Promise<string[]> {
  const out: string[] = [];
  try {
    for await (const [name, handle] of entries(await dir(path))) if (handle.kind === "directory") out.push(name);
  } catch (err) {
    if (String((err as Error).message).includes("(404)")) return [];
    throw err;
  }
  return out;
}

export async function createFolder(path: string): Promise<void> {
  await dir(path, true);
}
