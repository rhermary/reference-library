// Minimal OneDrive access through Microsoft Graph, called directly from the browser.

import { getToken } from "./auth";

const GRAPH = "https://graph.microsoft.com/v1.0";
const GRAPH_BETA = "https://graph.microsoft.com/beta";
/** Graph limits simple uploads to 4 MB; bigger files need an upload session. */
const SIMPLE_UPLOAD_LIMIT = 4 * 1024 * 1024;
/** Upload session chunks must be multiples of 320 KiB. 32 x 320 KiB = 10 MiB. */
const CHUNK = 32 * 320 * 1024;
const MAX_RETRIES = 6;

export interface DriveItem {
  id: string;
  name: string;
  eTag: string;
  size: number;
  lastModifiedDateTime: string;
  webUrl: string;
}

/**
 * Link that opens an item on the OneDrive website. Personal accounts can get a webUrl on
 * microsoftpersonalcontent.com, an API host that only shows "Access token is empty" in a tab.
 */
export function openInOneDrive(item: Pick<DriveItem, "id" | "webUrl">): string {
  if (!item.webUrl || !new URL(item.webUrl).hostname.endsWith("microsoftpersonalcontent.com")) return item.webUrl;
  const cid = item.id.split("!")[0];
  return `https://onedrive.live.com/?${new URLSearchParams({ id: item.id, cid })}`;
}

/** Raised when the file changed on OneDrive since we opened it. */
export class ConflictError extends Error {
  constructor() {
    super("The file was changed on another device since you opened it.");
  }
}

/** Paths are relative to the app's own folder in OneDrive (Apps/<app name>). */
function itemUrl(path: string): string {
  const encoded = path.split("/").map(encodeURIComponent).join("/");
  return `${GRAPH}/me/drive/special/approot:/${encoded}:`;
}

/** Get (and on first use, create) the app folder; returns its web link. */
export async function getAppFolder(): Promise<DriveItem> {
  return (await graph(`${GRAPH}/me/drive/special/approot?$select=id,name,eTag,size,lastModifiedDateTime,webUrl`)).json();
}

async function graph(url: string, init: RequestInit = {}): Promise<Response> {
  const token = await getToken();
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);
  let res = await fetch(url, { ...init, headers });
  // Too many requests, or OneDrive is busy: wait as long as it asks, then try again.
  for (let attempt = 0; [429, 503, 504].includes(res.status) && attempt < MAX_RETRIES; attempt++) {
    const seconds = Number(res.headers.get("Retry-After")) || 2 ** (attempt + 1);
    await new Promise((done) => setTimeout(done, Math.min(seconds, 300) * 1000));
    // The wait can outlast the token.
    headers.set("Authorization", `Bearer ${await getToken()}`);
    res = await fetch(url, { ...init, headers });
  }
  if (res.status === 412) throw new ConflictError();
  if (!res.ok) {
    let detail = "";
    try {
      detail = (await res.json())?.error?.message ?? "";
    } catch {
      /* not JSON */
    }
    throw new Error(`OneDrive request failed (${res.status}) ${detail}`.trim());
  }
  return res;
}

export async function getMe(): Promise<{ displayName: string; mail?: string }> {
  return (await graph(`${GRAPH}/me?$select=displayName,mail`)).json();
}

export async function getItem(path: string): Promise<DriveItem> {
  const select = "id,name,eTag,size,lastModifiedDateTime,webUrl";
  return (await graph(`${itemUrl(path)}?$select=${select}`)).json();
}

/**
 * Download a file's bytes.
 *
 * Personal OneDrive no longer serves `/content` redirects to browsers reliably:
 * the redirect target (my.microsoftpersonalcontent.com) answers 401 "Access
 * token is empty" because the browser drops the Authorization header across
 * origins. So we try several documented routes in turn and keep the first that
 * works, remembering it for next time.
 */
export async function download(path: string): Promise<{ item: DriveItem; bytes: Uint8Array }> {
  const item = await getItem(path);
  const bytes = await downloadById(item.id);
  return { item, bytes };
}

type Route = { name: string; run: (id: string) => Promise<Response> };

const ROUTES: Route[] = [
  // contentStream sends the bytes without a redirect, but is only documented on Graph's beta endpoint.
  { name: "contentStream-beta", run: (id) => graph(`${GRAPH_BETA}/me/drive/items/${id}/contentStream`) },
  { name: "contentStream", run: (id) => graph(`${GRAPH}/me/drive/items/${id}/contentStream`) },
  {
    name: "downloadUrl",
    run: async (id) => fetchOk(await downloadUrl(id)),
  },
  {
    name: "downloadUrl+tempauth",
    run: async (id) => {
      const url = await downloadUrl(id);
      const tempauth = new URL(url).searchParams.get("tempauth");
      if (!tempauth) throw new Error("no tempauth in download URL");
      return fetchOk(url, { headers: { Authorization: `Bearer ${tempauth}` } });
    },
  },
  {
    name: "downloadUrl+token",
    run: async (id) => fetchOk(await downloadUrl(id), { headers: { Authorization: `Bearer ${await getToken()}` } }),
  },
  { name: "content", run: (id) => graph(`${GRAPH}/me/drive/items/${id}/content`) },
];

const ROUTE_KEY = "reference-library:download-route";

async function downloadUrl(id: string): Promise<string> {
  const key = "@microsoft.graph.downloadUrl";
  const item = `${GRAPH}/me/drive/items/${id}`;
  // The property can be missing when selected by name, so fall back to the full item.
  const url =
    (await (await graph(`${item}?$select=id,${key}`)).json())[key] ?? (await (await graph(item)).json())[key];
  if (!url) throw new Error("no download URL returned");
  return url;
}

async function fetchOk(url: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${new URL(url).host}`);
  return res;
}

/**
 * Download by item id. `check` throws when the bytes can't be the file (a route may
 * answer 200 with an error page or nothing); that route is skipped and the next one tried.
 */
export async function downloadById(id: string, check?: (bytes: Uint8Array) => void): Promise<Uint8Array> {
  const preferred = localStorage.getItem(ROUTE_KEY);
  const routes = [...ROUTES].sort((a, b) => Number(b.name === preferred) - Number(a.name === preferred));
  const failures: string[] = [];
  for (const route of routes) {
    try {
      const res = await route.run(id);
      const bytes = new Uint8Array(await res.arrayBuffer());
      check?.(bytes);
      localStorage.setItem(ROUTE_KEY, route.name);
      return bytes;
    } catch (err) {
      failures.push(`${route.name}: ${(err as Error).message}`);
    }
  }
  throw new Error(`Download failed by every route. ${failures.join(" | ")}`);
}

/**
 * Upload bytes to `path`. When `ifMatch` is given, the upload is refused
 * (ConflictError) if the file changed on OneDrive in the meantime, or, with
 * "new", if the file already exists.
 */
export async function upload(path: string, bytes: Uint8Array, ifMatch?: string): Promise<DriveItem> {
  if (ifMatch !== "new") return send(path, bytes, "replace", ifMatch);
  try {
    return await send(path, bytes, "fail");
  } catch (err) {
    if (String((err as Error).message).includes("(409)")) throw new ConflictError();
    throw err;
  }
}

async function send(path: string, bytes: Uint8Array, onExisting: "replace" | "fail", ifMatch?: string): Promise<DriveItem> {
  const body = bytes as Uint8Array<ArrayBuffer>;
  if (bytes.byteLength <= SIMPLE_UPLOAD_LIMIT) {
    const headers: Record<string, string> = { "Content-Type": "application/octet-stream" };
    if (ifMatch) headers["If-Match"] = ifMatch;
    const res = await graph(`${itemUrl(path)}/content?@microsoft.graph.conflictBehavior=${onExisting}`, { method: "PUT", headers, body });
    return res.json();
  }

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (ifMatch) headers["If-Match"] = ifMatch;
  const session = await (
    await graph(`${itemUrl(path)}/createUploadSession`, {
      method: "POST",
      headers,
      body: JSON.stringify({ item: { "@microsoft.graph.conflictBehavior": onExisting } }),
    })
  ).json();

  const total = bytes.byteLength;
  for (let start = 0; start < total; start += CHUNK) {
    const end = Math.min(start + CHUNK, total);
    // The upload URL is pre-authenticated: no Authorization header allowed.
    const res = await fetch(session.uploadUrl, {
      method: "PUT",
      headers: { "Content-Range": `bytes ${start}-${end - 1}/${total}` },
      body: body.subarray(start, end),
    });
    if (res.status === 412) throw new ConflictError();
    if (!res.ok) throw new Error(`Upload failed (${res.status}) at byte ${start}`);
    if (end === total) return res.json();
  }
  throw new Error("Upload did not complete");
}

// ---------- Files and folders inside the app folder ----------

export interface FileEntry {
  id: string;
  name: string;
  /** Path relative to the app folder, e.g. "PDFs/CVPR-2024/Wu2024OpenVocabularyVA.pdf". */
  path: string;
  webUrl: string;
}

export async function getItemOrNull(path: string): Promise<DriveItem | null> {
  try {
    return await getItem(path);
  } catch (err) {
    if (String((err as Error).message).includes("(404)")) return null;
    throw err;
  }
}

const failedWith = (err: unknown, status: number) => String((err as Error).message).includes(`(${status})`);

/** Ids of folders already found or created, so that moving many files doesn't look them up each time. */
const folderIds = new Map<string, Promise<string>>();

/** The id of a folder, created with its parents if needed (like mkdir -p). */
function ensureFolder(path: string): Promise<string> {
  const key = path.split("/").filter(Boolean).join("/");
  let id = folderIds.get(key);
  if (!id) {
    id = findOrCreate(key);
    folderIds.set(key, id);
    id.catch(() => folderIds.delete(key));
  }
  return id;
}

async function findOrCreate(path: string): Promise<string> {
  if (!path) return (await getAppFolder()).id;
  const existing = await getItemOrNull(path);
  if (existing) return existing.id;
  const cut = path.lastIndexOf("/");
  const parent = await ensureFolder(path.slice(0, Math.max(cut, 0)));
  try {
    // By the parent's id: personal OneDrive answers 400 when the parent is given as a path.
    const res = await graph(`${GRAPH}/me/drive/items/${parent}/children`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: path.slice(cut + 1), folder: {} }),
    });
    return (await res.json()).id;
  } catch (err) {
    // 409: created meanwhile by another request, fine.
    if (failedWith(err, 400)) {
      // Uploading a file creates the folders on its way. The file itself isn't needed.
      const file = await send(`${path}/new-folder.txt`, new TextEncoder().encode("Temporary file, safe to delete."), "replace");
      await removeItem(file.id);
    } else if (!failedWith(err, 409)) throw err;
    return (await getItem(path)).id;
  }
}

/** The address of OneDrive's own picture of a file, if it made one. */
export async function thumbnail(id: string): Promise<string | null> {
  const res = await graph(`${GRAPH}/me/drive/items/${id}/thumbnails?$select=large`);
  return (await res.json()).value?.[0]?.large?.url ?? null;
}

/** Move and/or rename a file. Fails rather than overwrite an existing file. */
export async function moveItem(id: string, folderPath: string, name: string): Promise<DriveItem> {
  const patch = async (query: string) =>
    graph(`${GRAPH}/me/drive/items/${id}${query}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ parentReference: { id: await ensureFolder(folderPath) }, name }),
    });
  try {
    return await (await patch("?@microsoft.graph.conflictBehavior=fail")).json();
  } catch (err) {
    // The folder may have been removed since we looked it up.
    folderIds.clear();
    if (!failedWith(err, 400)) throw err;
    // In case it is the option that is refused, make sure ourselves that nothing is overwritten.
    if (await getItemOrNull(`${folderPath}/${name}`)) throw new Error(`"${folderPath}/${name}" already exists (409)`);
    return (await patch("")).json();
  }
}

/** Move a file to the OneDrive recycle bin. */
export async function removeItem(id: string): Promise<void> {
  await graph(`${GRAPH}/me/drive/items/${id}`, { method: "DELETE" });
}

/** Every PDF anywhere inside the app folder. */
export async function listPdfs(onProgress?: (n: number) => void): Promise<FileEntry[]> {
  const out: FileEntry[] = [];
  const queue: { url: string; prefix: string }[] = [
    { url: `${GRAPH}/me/drive/special/approot/children?$top=999&$select=id,name,folder,file,webUrl`, prefix: "" },
  ];
  while (queue.length) {
    const { url, prefix } = queue.shift()!;
    let next: string | undefined = url;
    while (next) {
      const page: { value: any[]; "@odata.nextLink"?: string } = await (await graph(next)).json();
      for (const item of page.value) {
        const path = prefix ? `${prefix}/${item.name}` : item.name;
        if (item.folder) {
          queue.push({
            url: `${GRAPH}/me/drive/items/${item.id}/children?$top=999&$select=id,name,folder,file,webUrl`,
            prefix: path,
          });
        } else if (/\.pdf$/i.test(item.name)) {
          out.push({ id: item.id, name: item.name, path, webUrl: item.webUrl });
          onProgress?.(out.length);
        }
      }
      next = page["@odata.nextLink"];
    }
  }
  return out;
}

/** Files directly inside a folder of the app folder (empty if the folder doesn't exist). */
export async function listFolder(path: string, depth = 0): Promise<(FileEntry & { lastModified: string })[]> {
  const out: (FileEntry & { lastModified: string })[] = [];
  const inside: ReturnType<typeof listFolder>[] = [];
  let next: string | undefined = `${itemUrl(path)}/children?$top=999&$select=id,name,file,folder,webUrl,lastModifiedDateTime`;
  try {
    while (next) {
      const page: { value: any[]; "@odata.nextLink"?: string } = await (await graph(next)).json();
      for (const item of page.value) {
        if (item.file) out.push({ id: item.id, name: item.name, path: `${path}/${item.name}`, webUrl: item.webUrl, lastModified: item.lastModifiedDateTime });
        else if (item.folder && depth > 0) inside.push(listFolder(`${path}/${item.name}`, depth - 1));
      }
      next = page["@odata.nextLink"];
    }
    for (const files of await Promise.all(inside)) out.push(...files);
  } catch (err) {
    if (String((err as Error).message).includes("(404)")) return [];
    throw err;
  }
  return out;
}

/** Names of the folders directly inside a folder (empty if it doesn't exist). */
export async function listFolders(path: string): Promise<string[]> {
  const out: string[] = [];
  let next: string | undefined = `${itemUrl(path)}/children?$top=999&$select=name,folder`;
  try {
    while (next) {
      const page: { value: any[]; "@odata.nextLink"?: string } = await (await graph(next)).json();
      for (const item of page.value) if (item.folder) out.push(item.name);
      next = page["@odata.nextLink"];
    }
  } catch (err) {
    if (failedWith(err, 404)) return [];
    throw err;
  }
  return out;
}

/** Create a folder, with its parents. Nothing happens when it exists. */
export async function createFolder(path: string): Promise<void> {
  // It may have been removed since we looked it up.
  folderIds.delete(path);
  await ensureFolder(path);
}
