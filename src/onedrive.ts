// Minimal OneDrive access through Microsoft Graph, called directly from the browser.

import { getToken } from "./auth";

const GRAPH = "https://graph.microsoft.com/v1.0";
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
  const res = await graph(`${GRAPH}/me/drive/items/${id}?$select=id,@microsoft.graph.downloadUrl`);
  const url = (await res.json())["@microsoft.graph.downloadUrl"];
  if (!url) throw new Error("no download URL returned");
  return url;
}

async function fetchOk(url: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res;
}

export async function downloadById(id: string): Promise<Uint8Array> {
  const preferred = localStorage.getItem(ROUTE_KEY);
  const routes = [...ROUTES].sort((a, b) => Number(b.name === preferred) - Number(a.name === preferred));
  const failures: string[] = [];
  for (const route of routes) {
    try {
      const res = await route.run(id);
      const bytes = new Uint8Array(await res.arrayBuffer());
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
 * (ConflictError) if the file changed on OneDrive in the meantime.
 */
export async function upload(path: string, bytes: Uint8Array, ifMatch?: string): Promise<DriveItem> {
  const body = bytes as Uint8Array<ArrayBuffer>;
  if (bytes.byteLength <= SIMPLE_UPLOAD_LIMIT) {
    const headers: Record<string, string> = { "Content-Type": "application/octet-stream" };
    if (ifMatch) headers["If-Match"] = ifMatch;
    const res = await graph(`${itemUrl(path)}/content`, { method: "PUT", headers, body });
    return res.json();
  }

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (ifMatch) headers["If-Match"] = ifMatch;
  const session = await (
    await graph(`${itemUrl(path)}/createUploadSession`, {
      method: "POST",
      headers,
      body: JSON.stringify({ item: { "@microsoft.graph.conflictBehavior": "replace" } }),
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
