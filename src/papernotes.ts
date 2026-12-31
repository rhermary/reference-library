// The notes of papers used to be in Notes/, among the free notes. They are moved to Papers/, once.

import { app, lib } from "./app";
import { get, set } from "./cache";
import { paperFor, type Canvas } from "./canvas";
import * as drive from "./drive";
import { listMaps } from "./mapfiles";
import { moveNote, notePath, unmovedNotes } from "./notes";

/** Move the notes of papers that are still in Notes/. Returns how many were moved. */
export async function movePaperNotes(): Promise<number> {
  const todo = unmovedNotes().filter((key) => lib().byCitekey(key));
  let moved = 0;
  const worker = async () => {
    for (let key = todo.pop(); key; key = todo.pop()) if (await moveNote(key)) moved++;
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  if (moved) await repointMaps().catch(() => undefined);
  return moved;
}

/** Cards of papers name the file of their note, for Obsidian. True if one had to change. */
export function repoint(canvas: Partial<Canvas>): boolean {
  let changed = false;
  for (const n of canvas.nodes ?? []) {
    const a = n.type === "file" ? paperFor(n.file) : undefined;
    if (!a || n.file === notePath(a.citekey)) continue;
    n.file = notePath(a.citekey);
    changed = true;
  }
  return changed;
}

async function repointMaps(): Promise<void> {
  for (const m of await listMaps()) {
    const key = `map:${m.path}`;
    // An open map, or one with changes to upload, gets it when it is saved.
    if (app.openMapPath === m.path || (await get<{ dirty?: boolean }>(key))?.dirty) continue;
    try {
      const item = await drive.getItem(m.path);
      const canvas = JSON.parse(new TextDecoder().decode(await drive.downloadById(item.id)) || "{}") as Canvas;
      if (!repoint(canvas)) continue;
      if (app.openMapPath === m.path) continue;
      const saved = await drive.upload(m.path, new TextEncoder().encode(JSON.stringify(canvas, null, "\t")), item.eTag);
      await set(key, { canvas, eTag: saved.eTag });
    } catch {
      // The app finds the note by its name anyway.
    }
  }
}
