// Drawings, in the format of Obsidian's Excalidraw plugin: <name>.excalidraw.md, a Markdown file with
// the texts of the drawing, the pictures in it ("## Embedded Files") and the drawing itself as JSON,
// compressed or not. Plain .excalidraw files work too.

import LZString from "lz-string";
import { esc } from "./app";
import { ConflictError, hasRecycleBin } from "./drive";
import { loadNote, removeNote, saveCopy, saveNote, type Note } from "./notes";
import type { Article } from "./db";
import type { Mount } from "./draw";
import { attach, cleanName, fileUrl, folderOf, forget, isImage, nameOf, pageRemoved, pageSaved, resolve } from "./pages";

interface Element {
  id: string;
  type: string;
  text?: string;
  originalText?: string;
  /** With the [[links]] the plugin shows as plain text. */
  rawText?: string;
  fileId?: string | null;
  isDeleted?: boolean;
}

export interface Scene {
  type?: string;
  version?: number;
  source?: string;
  elements: Element[];
  appState?: Record<string, unknown>;
  files?: Record<string, { id: string; mimeType: string; dataURL: string; created: number }>;
}

interface Parsed {
  scene: Scene;
  /** What comes before the drawing: properties, and text added by hand. */
  head: string;
  /** The "## Element Links" part, kept as it is. */
  links: string;
  /** Pictures and others, "id: [[file]]", by id. */
  embedded: Map<string, string>;
  compressed: boolean;
}

const HEAD = `---

excalidraw-plugin: parsed
tags: [excalidraw]

---
==⚠  Switch to EXCALIDRAW VIEW in the MORE OPTIONS menu of this document. ⚠==

`;
const isPlain = (path: string) => /\.excalidraw$/i.test(path);

function section(text: string, title: string): string {
  const m = new RegExp(`^#+ ${title}[ \\t]*\\n([\\s\\S]*?)(?=^#+ (?:Element Links|Embedded Files|Drawing)[ \\t]*$|^%%[ \\t]*$|(?![\\s\\S]))`, "m").exec(text);
  return m ? m[1].trim() : "";
}

export function parse(text: string, path: string): Parsed {
  const empty: Parsed = { scene: { elements: [] }, head: HEAD, links: "", embedded: new Map(), compressed: false };
  if (!text.trim()) return empty;
  if (isPlain(path)) return { ...empty, scene: JSON.parse(text) as Scene };
  const at = text.search(/^#+ Drawing[ \t]*$/m);
  const block = /```(compressed-json|json)\s*\n([\s\S]*?)```/.exec(at < 0 ? text : text.slice(at));
  if (!block) throw new Error("There is no drawing in this file.");
  const compressed = block[1] === "compressed-json";
  const json = compressed ? LZString.decompressFromBase64(block[2].replace(/\s+/g, "")) : block[2];
  if (!json) throw new Error("The drawing could not be unpacked.");
  const start = text.search(/^(?:# Excalidraw Data|#+ Text Elements|%%[ \t]*\n#+ Drawing|#+ Drawing)[ \t]*$/m);
  const embedded = new Map<string, string>();
  for (const line of section(text, "Embedded Files").split("\n")) {
    const m = /^([\w-]+):\s*(.+)$/.exec(line.trim());
    if (m) embedded.set(m[1], m[2]);
  }
  return { scene: JSON.parse(json) as Scene, head: text.slice(0, start), links: section(text, "Element Links"), embedded, compressed };
}

export function serialize(p: Parsed, path: string): string {
  if (isPlain(path)) return JSON.stringify(p.scene, null, 2);
  let all = JSON.stringify(p.scene.elements.filter((e) => !e.isDeleted));
  // The plugin only reads texts whose id has 8 characters; Excalidraw makes longer ones.
  for (const e of p.scene.elements) if (e.type === "text" && !e.isDeleted && e.id.length > 8) all = all.replaceAll(`"${e.id}"`, `"${e.id.slice(0, 8)}"`);
  const elements = JSON.parse(all) as Element[];
  const texts = elements.filter((e) => e.type === "text").map((e) => `${e.rawText ?? e.originalText ?? e.text ?? ""} ^${e.id}\n\n`);
  const used = new Set(elements.map((e) => e.fileId));
  const files = [...p.embedded].filter(([id]) => used.has(id)).map(([id, what]) => `${id}: ${what}\n`);
  // The pictures are files of their own; one that couldn't be saved stays in the drawing.
  const left = Object.fromEntries(Object.entries(p.scene.files ?? {}).filter(([id]) => used.has(id) && !p.embedded.has(id)));
  const json = JSON.stringify({ ...p.scene, elements, files: left }, null, p.compressed ? undefined : "\t");
  const block = p.compressed ? `\`\`\`compressed-json\n${LZString.compressToBase64(json).replace(/(.{256})/g, "$1\n\n").trim()}\n\`\`\`` : `\`\`\`json\n${json}\n\`\`\``;
  return `${p.head.replace(/\s*$/, "\n\n\n")}# Excalidraw Data\n\n## Text Elements\n${texts.join("")}${p.links ? `## Element Links\n${p.links}\n\n` : ""}${files.length ? `## Embedded Files\n${files.join("")}\n` : ""}%%\n## Drawing\n${block}\n%%`;
}

const asPage = (path: string) => ({ citekey: path, title: "", note_path: path, note_start: "" }) as Article;

/** Get the pictures of a drawing from their files. */
async function addPictures(p: Parsed, path: string): Promise<void> {
  p.scene.files = { ...p.scene.files };
  await Promise.all(
    [...p.embedded].map(async ([id, what]) => {
      const target = /^!?\[\[([^\]|]+)/.exec(what)?.[1];
      if (p.scene.files![id] || !target || !isImage(target)) return;
      try {
        const blob = await (await fetch(await fileUrl(target, path))).blob();
        p.scene.files![id] = { id, mimeType: blob.type, dataURL: await dataUrl(blob), created: Date.now() };
      } catch {
        // Excalidraw shows an empty frame in its place.
      }
    }),
  );
}

const dataUrl = (blob: Blob) =>
  new Promise<string>((done, fail) => {
    const r = new FileReader();
    r.onload = () => done(r.result as string);
    r.onerror = () => fail(r.error!);
    r.readAsDataURL(blob);
  });

const dark = () => window.matchMedia("(prefers-color-scheme: dark)").matches;

/** The drawing as a picture, for a note. */
export async function picture(path: string): Promise<Blob> {
  const p = parse((await loadNote(asPage(path))).text, path);
  await addPictures(p, path);
  window.EXCALIDRAW_ASSET_PATH = new URL(`${import.meta.env.BASE_URL}excalidraw/`, location.href).href;
  const { exportToSvg, restore } = await import("@excalidraw/excalidraw");
  const { elements, appState, files } = restore(p.scene as unknown as Parameters<typeof restore>[0], null, null);
  const svg = await exportToSvg({ elements: elements.filter((e) => !e.isDeleted), files, exportPadding: 10, appState: { ...appState, exportBackground: false, exportWithDarkMode: dark() } });
  return new Blob([svg.outerHTML], { type: "image/svg+xml" });
}

// ---------- The window ----------

/** Where a new drawing for this note goes. */
export function newDrawingPath(notePath: string): string {
  const d = new Date();
  const two = (n: number) => String(n).padStart(2, "0");
  const name = cleanName(`Drawing ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}.${two(d.getMinutes())}.${two(d.getSeconds())}`);
  const folder = folderOf(notePath);
  return `${/(^|\/)attachments$/i.test(folder) ? folder : `${folder}/attachments`}/${name}.excalidraw.md`;
}

/**
 * Open a drawing over whatever is showing. Resolves when it is closed, with whether there is a
 * drawing: a new one left empty isn't saved.
 */
export async function openDrawing(path: string): Promise<boolean> {
  const dialog = document.createElement("dialog");
  dialog.id = "drawing";
  dialog.innerHTML = `
    <header class="viewer-bar">
      <button class="ghost small" data-done>✕ Done</button>
      <span class="grow">${esc(nameOf(path).replace(/\.excalidraw$/i, ""))}</span>
      <span class="muted small" role="status">Loading…</span>
      <button class="ghost small" data-trash hidden>Delete</button>
    </header>`;
  document.body.appendChild(dialog);
  dialog.showModal();
  const say = (t: string) => (dialog.querySelector("[role=status]")!.textContent = t);
  const trash = dialog.querySelector<HTMLElement>("[data-trash]")!;

  let note: Note;
  let parsed: Parsed;
  let latest: (() => Scene) | null = null;
  let timer: number | undefined;
  let saving: Promise<void> = Promise.resolve();
  let stopped = false;
  let changed = false;
  const raw = new Map<string, { shown: string; raw: string }>();

  const save = (): Promise<void> => {
    window.clearTimeout(timer);
    saving = saving.then(async () => {
      if (!latest || stopped) return;
      const scene = latest();
      latest = null;
      if (!note.eTag && !note.pending && !scene.elements.some((e) => !e.isDeleted)) return;
      say("Saving…");
      // The plugin's texts with links stay as they are, unless the text was changed here.
      for (const e of scene.elements) {
        const was = raw.get(e.id);
        if (e.type === "text" && was) e.rawText = was.shown === (e.originalText ?? e.text) ? was.raw : (e.originalText ?? e.text);
      }
      parsed.scene = scene;
      if (!isPlain(path))
        for (const [id, f] of Object.entries(scene.files ?? {})) {
          if (parsed.embedded.has(id) || !scene.elements.some((e) => e.fileId === id && !e.isDeleted)) continue;
          const blob = await (await fetch(f.dataURL)).blob();
          const link = await attach(path, new File([blob], `image.${blob.type.slice(6).replace(/\+.*/, "")}`, { type: blob.type })).catch(() => null);
          if (link) parsed.embedded.set(id, link.replace(/^!/, ""));
        }
      try {
        Object.assign(note, { localOnly: false, pending: false }, await saveNote({ ...note, text: serialize(parsed, path) }));
        pageSaved(path, note.text);
        changed = true;
        trash.hidden = false;
        if (!latest) say(note.localOnly ? "Saved on this device only" : "Saved");
      } catch (err) {
        if (err instanceof ConflictError) {
          stopped = true;
          await saveCopy({ ...note, text: serialize(parsed, path) }).catch(() => undefined);
          say("Changed on another device: yours was saved as a copy");
        } else {
          latest ??= () => scene;
          say(`Not saved: ${(err as Error).message}`);
        }
      }
    });
    return saving;
  };

  try {
    note = await loadNote(asPage(path));
    parsed = parse(note.text, path);
    for (const e of parsed.scene.elements) if (e.type === "text" && e.rawText !== undefined) raw.set(e.id, { shown: e.originalText ?? e.text ?? "", raw: e.rawText });
    await addPictures(parsed, path);
    trash.hidden = !note.eTag;
    const frame = document.createElement("iframe");
    frame.title = "Drawing";
    frame.addEventListener("drawing-ready", (e) => {
      say(note.eTag ? "Saved" : "");
      (e as CustomEvent<(m: Mount) => void>).detail({
        // A copy that belongs to the other page.
        scene: parsed.scene,
        dark: dark(),
        onChange: (scene) => {
          if (stopped) return;
          latest = scene;
          say("Unsaved");
          window.clearTimeout(timer);
          timer = window.setTimeout(() => void save(), 2000);
        },
      });
      frame.focus();
    });
    frame.src = `${import.meta.env.BASE_URL}draw.html`;
    dialog.append(frame);
  } catch (err) {
    say(`Could not open the drawing: ${(err as Error).message}`);
  }

  const hidden = () => document.visibilityState === "hidden" && void save();
  document.addEventListener("visibilitychange", hidden);
  return new Promise((done) => {
    const close = async (deleted = false) => {
      if (!deleted) {
        await save();
        // Not saved, and nothing more to try: stay, rather than lose it.
        if (latest && !confirm("The drawing is not saved. Close it anyway?")) return;
      }
      document.removeEventListener("visibilitychange", hidden);
      window.clearTimeout(timer);
      dialog.close();
      dialog.remove();
      if (changed || deleted) forget(path);
      done(!deleted && !!note?.text.trim());
    };
    dialog.querySelector<HTMLElement>("[data-done]")!.onclick = () => void close();
    // Escape is for Excalidraw: leaving a tool must not close the drawing.
    dialog.addEventListener("cancel", (e) => e.preventDefault());
    trash.onclick = async () => {
      if (!confirm(`Delete this drawing? ${hasRecycleBin() ? "You can get it back from the OneDrive recycle bin." : "This can't be undone."}`)) return;
      stopped = true;
      latest = null;
      await saving;
      try {
        await removeNote(path);
        pageRemoved(path);
        await close(true);
      } catch (err) {
        stopped = false;
        say(`Not deleted: ${(err as Error).message}`);
      }
    };
  });
}

/** Open the drawing a note shows. */
export function openShown(target: string, from: string): void {
  const path = resolve(target, from);
  if (path) void openDrawing(path);
}
