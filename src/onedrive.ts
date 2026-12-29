// Minimal OneDrive access through Microsoft Graph, called directly from the browser.

import { getToken } from "./auth";

const GRAPH = "https://graph.microsoft.com/v1.0";
const GRAPH_BETA = "https://graph.microsoft.com/beta";
/** Graph limits simple uploads to 4 MB; bigger files need an upload session. */
const SIMPLE_UPLOAD_LIMIT = 4 * 1024 * 1024;
/** Upload session chunks must be multiples of 320 KiB. 32 x 320 KiB = 10 MiB. */
const CHUNK = 32 * 320 * 1024;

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
  const res = await fetch(url, { ...init, headers });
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

/** Create a folder path (like mkdir -p). */
export async function ensureFolder(path: string): Promise<void> {
  let parent = "";
  for (const name of path.split("/").filter(Boolean)) {
    const here = parent ? `${parent}/${name}` : name;
    if (!(await getItemOrNull(here))) {
      const url = parent ? `${itemUrl(parent)}/children` : `${GRAPH}/me/drive/special/approot/children`;
      try {
        await graph(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name, folder: {}, "@microsoft.graph.conflictBehavior": "fail" }),
        });
      } catch (err) {
        // Created meanwhile by another request: fine.
        if (!String((err as Error).message).includes("(409)")) throw err;
      }
    }
    parent = here;
  }
}

/** Move and/or rename a file. Fails rather than overwrite an existing file. */
export async function moveItem(id: string, folderPath: string, name: string): Promise<DriveItem> {
  await ensureFolder(folderPath);
  const folder = await getItem(folderPath);
  const res = await graph(`${GRAPH}/me/drive/items/${id}?@microsoft.graph.conflictBehavior=fail`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ parentReference: { id: folder.id }, name }),
  });
  return res.json();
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
  let next: string | undefined = `${itemUrl(path)}/children?$top=999&$select=id,name,file,folder,webUrl,lastModifiedDateTime`;
  try {
    while (next) {
      const page: { value: any[]; "@odata.nextLink"?: string } = await (await graph(next)).json();
      for (const item of page.value) {
        if (item.file) out.push({ id: item.id, name: item.name, path: `${path}/${item.name}`, webUrl: item.webUrl, lastModified: item.lastModifiedDateTime });
        else if (item.folder && depth > 0) out.push(...(await listFolder(`${path}/${item.name}`, depth - 1)));
      }
      next = page["@odata.nextLink"];
    }
  } catch (err) {
    if (String((err as Error).message).includes("(404)")) return [];
    throw err;
  }
  return out;
}
