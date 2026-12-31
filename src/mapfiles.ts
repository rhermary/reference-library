// Where mind maps are stored: Maps/<project>/<name>.canvas, or Maps/<name>.canvas
// for a map that belongs to no project.

import * as drive from "./drive";

export const MAPS_FOLDER = "Maps";

export interface MapFile {
  path: string;
  name: string;
  /** Folder name of the project, "" for none. */
  folder: string;
}

/** A map found in the folder. */
export interface ListedMap extends MapFile {
  id: string;
  modified: string;
}

/** Where this device remembers the map a project was left at. */
export const lastMapKey = (folder: string) => `reference-library:map:${safeName(folder).toLowerCase()}`;

/** A file or folder name OneDrive accepts. */
export const safeName = (s: string) => s.replace(/[\\/:*?"<>|#%]+/g, " ").replace(/\s+/g, " ").trim().replace(/\.+$/, "");

export const sameFolder = (folder: string, project: string) => folder.toLowerCase() === safeName(project).toLowerCase();

export const mapPath = (project: string | null, name: string) =>
  [MAPS_FOLDER, project ? safeName(project) : "", `${safeName(name)}.canvas`].filter(Boolean).join("/");

export function mapFile(path: string): MapFile {
  const parts = path.split("/");
  return { path, name: parts[parts.length - 1].replace(/\.canvas$/, ""), folder: parts.slice(1, -1).join("/") };
}

export async function listMaps(): Promise<ListedMap[]> {
  return (await drive.listFolder(MAPS_FOLDER, 2))
    .filter((f) => /.\.canvas$/.test(f.name))
    .map((f) => ({ ...mapFile(f.path), id: f.id, modified: f.lastModified }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
