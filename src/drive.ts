// Where the files are: OneDrive, or a folder on this computer.

import * as folder from "./folder";
import * as onedrive from "./onedrive";

export { ConflictError, openInOneDrive, type DriveItem, type FileEntry } from "./onedrive";

type Backend = Pick<typeof onedrive, "getItem" | "downloadById" | "upload" | "moveItem" | "removeItem" | "listPdfs" | "listFolder" | "listFolders" | "createFolder" | "thumbnail">;

let backend: Backend = onedrive;
/** Shown to the user. */
export let place = "OneDrive";
/** OneDrive has a recycle bin; files removed from a local folder are gone. */
export const hasRecycleBin = () => backend === onedrive;

export function useFolder(handle: FileSystemDirectoryHandle): void {
  folder.setRoot(handle);
  backend = folder;
  place = `the folder "${handle.name}"`;
}

export const getItem: Backend["getItem"] = (...a) => backend.getItem(...a);
export const downloadById: Backend["downloadById"] = (...a) => backend.downloadById(...a);
export const upload: Backend["upload"] = (...a) => backend.upload(...a);
export const moveItem: Backend["moveItem"] = (...a) => backend.moveItem(...a);
export const removeItem: Backend["removeItem"] = (...a) => backend.removeItem(...a);
export const listPdfs: Backend["listPdfs"] = (...a) => backend.listPdfs(...a);
export const listFolder: Backend["listFolder"] = (...a) => backend.listFolder(...a);
export const listFolders: Backend["listFolders"] = (...a) => backend.listFolders(...a);
export const thumbnail: Backend["thumbnail"] = (...a) => backend.thumbnail(...a);
export const createFolder: Backend["createFolder"] = (...a) => backend.createFolder(...a);

export async function getItemOrNull(path: string): Promise<onedrive.DriveItem | null> {
  try {
    return await getItem(path);
  } catch (err) {
    if (String((err as Error).message).includes("(404)")) return null;
    throw err;
  }
}
