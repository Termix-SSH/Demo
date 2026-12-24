import fs from "node:fs";
import path from "node:path";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, type Plugin } from "vite";
import svgr from "vite-plugin-svgr";

const root = import.meta.dirname;
// scripts/core.mjs makes this link before every dev, build and typecheck.
const coreLink = path.join(root, ".core");
const core = fs.realpathSync(coreLink);
const demoSrc = path.join(root, "src");

const { localeSplit } = (await import(
  path.join(core, "scripts/vite-locale-split.mjs")
)) as { localeSplit: (dir: string) => Plugin };

const coreVersion = (
  JSON.parse(fs.readFileSync(path.join(core, "package.json"), "utf8")) as {
    version?: string;
  }
).version;

/**
 * Core splits its English strings so its first load stays small. That needs
 * core's own chunking, without it the later strings run before i18next starts
 * and get lost. The demo ships them all up front.
 */
function allStrings(): Plugin {
  return { ...localeSplit(core), configResolved: undefined };
}

/** The demo's own files import packages from core's node_modules. */
function packagesFromCore(): Plugin {
  const anchor = path.join(core, "package.json");
  return {
    name: "demo-packages-from-core",
    enforce: "pre",
    async resolveId(source, importer, options) {
      if (!importer || !importer.startsWith(demoSrc)) return null;
      if (/^[./\0]/.test(source) || /^@(core)?\//.test(source)) return null;
      return this.resolve(source, anchor, { ...options, skipSelf: true });
    },
  };
}

/** Tailwind only looks under the demo, so tell it where core's classes are. */
function tailwindSources(): Plugin {
  const entry = path.join(core, "src/ui/index.css");
  return {
    name: "demo-tailwind-sources",
    enforce: "pre",
    transform(code, id) {
      if (id.split("?")[0] !== entry) return null;
      return `${code}\n@source "${path.join(core, "src")}";\n@source "${demoSrc}";\n`;
    },
  };
}

/** Core's public folder is served and copied as it is. The demo has no service worker cache. */
function demoServiceWorker(): Plugin {
  const body =
    "self.addEventListener('install', () => self.skipWaiting());\nself.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));\n";
  return {
    name: "demo-service-worker",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url?.split("?")[0] !== "/sw.js") return next();
        res.setHeader("Content-Type", "text/javascript");
        res.end(body);
      });
    },
    closeBundle() {
      const dist = path.join(root, "dist");
      if (fs.existsSync(dist)) fs.writeFileSync(path.join(dist, "sw.js"), body);
    },
  };
}

export default defineConfig({
  base: "./",
  publicDir: path.join(core, "public"),
  plugins: [
    packagesFromCore(),
    tailwindSources(),
    react(),
    tailwindcss(),
    svgr(),
    allStrings(),
    demoServiceWorker(),
  ],
  define: {
    "import.meta.env.VITE_APP_VERSION": JSON.stringify(coreVersion ?? "0.0.0"),
  },
  resolve: {
    alias: [
      {
        find: /^(react|react-dom)(\/.*)?$/,
        replacement: path.join(core, "node_modules/$1$2"),
      },
      { find: /^@core\//, replacement: core + "/" },
      { find: /^@\/types$/, replacement: path.join(core, "src/types") },
      { find: /^@\/types\//, replacement: path.join(core, "src/types") + "/" },
      { find: /^@\//, replacement: path.join(core, "src/ui") + "/" },
    ],
  },
  server: { fs: { allow: [root, core] } },
  build: { chunkSizeWarningLimit: 2000 },
});
