import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { defineConfig, type Plugin } from "vite";

/**
 * Writes sw.js, a service worker that keeps the app's own files so it opens
 * without internet. The page itself is still fetched first when online, so a new
 * version shows up at the next reload.
 */
function offline(): Plugin {
  return {
    name: "offline",
    apply: "build",
    enforce: "post",
    generateBundle(_, bundle) {
      const files = ["./", ...Object.keys(bundle).filter((f) => f !== "index.html"), ...readdirSync("public")];
      const version = createHash("sha256")
        .update(JSON.stringify(Object.values(bundle).map((f) => (f.type === "chunk" ? f.code : f.source.toString()))))
        .digest("hex")
        .slice(0, 12);
      this.emitFile({
        type: "asset",
        fileName: "sw.js",
        source: `const CACHE = "app-${version}";
const FILES = ${JSON.stringify(files)};
self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: "reload" })))));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith("app-") && k !== CACHE).map((k) => caches.delete(k)))));
});
self.addEventListener("fetch", (e) => {
  const { request } = e;
  if (request.method !== "GET" || !request.url.startsWith(self.registration.scope)) return;
  e.respondWith(
    request.mode === "navigate"
      ? fetch(request).catch(() => caches.match("./", { ignoreVary: true }))
      : caches.match(request, { ignoreVary: true }).then((hit) => hit ?? fetch(request)),
  );
});
`,
      });
    },
  };
}

// BASE_PATH is set by the GitHub Pages workflow (e.g. "/reference-library/").
export default defineConfig({
  base: process.env.BASE_PATH ?? "/",
  plugins: [offline()],
  server: { port: 5173 },
});
