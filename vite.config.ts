import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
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
      // Everything the app and the drawings need, but not Excalidraw's translations and diagrams
      // from text (150 files): those are fetched if they are ever used.
      const needed = new Set<string>();
      const visit = (name: string) => {
        const c = bundle[name];
        if (needed.has(name) || c?.type !== "chunk") return;
        needed.add(name);
        c.imports.forEach(visit);
        for (const d of c.dynamicImports) {
          const to = bundle[d];
          if (to?.type === "chunk" && !to.moduleIds.some((id) => /excalidraw\/dist\/\w+\/locales\/|\/mermaid-to-excalidraw\/|\/mermaid\//.test(id))) visit(d);
        }
      };
      for (const [name, c] of Object.entries(bundle)) if (c.type === "chunk" && c.isEntry) visit(name);
      // Only the files directly in public/ (icons): the demo video in public/demo/ is not part of the app.
      const publicFiles = readdirSync("public", { withFileTypes: true }).filter((f) => f.isFile()).map((f) => f.name);
      const files = ["./", ...Object.keys(bundle).filter((f) => f !== "index.html" && (bundle[f].type === "asset" || needed.has(f))), ...publicFiles];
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
      ? fetch(request).catch(async () => (await caches.match(request, { ignoreVary: true })) ?? caches.match("./", { ignoreVary: true }))
      : caches.match(request, { ignoreVary: true }).then((hit) => hit ?? fetch(request)),
  );
});
`,
      });
    },
  };
}

const FONTS = "node_modules/@excalidraw/excalidraw/dist/prod/fonts";

/** Excalidraw's fonts, served by the app. Not Xiaolai: 13 MB, for Chinese and Japanese only. */
function drawingFonts(): Plugin {
  const names = readdirSync(FONTS, { recursive: true, encoding: "utf8" })
    .map((f) => f.replace(/\\/g, "/"))
    .filter((f) => f.endsWith(".woff2") && !f.startsWith("Xiaolai/"));
  return {
    name: "drawing-fonts",
    generateBundle() {
      for (const f of names) this.emitFile({ type: "asset", fileName: `excalidraw/fonts/${f}`, source: readFileSync(`${FONTS}/${f}`) });
    },
    configureServer(server) {
      server.middlewares.use("/excalidraw/fonts", (req, res, next) => {
        const f = names.find((n) => req.url === `/${n}`);
        if (!f) return next();
        res.setHeader("Content-Type", "font/woff2");
        res.end(readFileSync(`${FONTS}/${f}`));
      });
    },
  };
}

/** KaTeX's fonts in one format: every browser the app runs in reads woff2. */
function mathFonts(): Plugin {
  return {
    name: "math-fonts",
    enforce: "pre",
    transform: (code, id) => (/katex\.min\.css/.test(id) ? code.replace(/,url\([^)]*\.(?:woff|ttf)\) format\("\w+"\)/g, "") : undefined),
  };
}

// BASE_PATH is set by the GitHub Pages workflow (e.g. "/reference-library/").
export default defineConfig({
  base: process.env.BASE_PATH ?? "/",
  plugins: [mathFonts(), drawingFonts(), offline()],
  build: { rolldownOptions: { input: ["index.html", "draw.html"] } },
  optimizeDeps: { entries: ["index.html", "draw.html"] },
  server: { port: 5173 },
});
