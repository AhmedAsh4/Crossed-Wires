import fs from "node:fs";
import path from "node:path";
import { defineConfig, loadEnv, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

interface HeaderRule {
  match: RegExp;
  headers: [string, string][];
}

/** Parse Cloudflare Pages `_headers`: an unindented path line, then indented `Name: value`. */
function parseHeaders(text: string): HeaderRule[] {
  const rules: HeaderRule[] = [];
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim() || raw.trim().startsWith("#")) continue;
    if (!/^\s/.test(raw)) {
      const pattern = raw
        .trim()
        .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
        .replace(/\*/g, ".*")
        .replace(/:[a-z]+/gi, "[^/]+");
      rules.push({ match: new RegExp(`^${pattern}$`), headers: [] });
      continue;
    }
    const sep = raw.indexOf(":");
    rules.at(-1)?.headers.push([raw.slice(0, sep).trim(), raw.slice(sep + 1).trim()]);
  }
  return rules;
}

function statsOrigin(url: string | undefined): string {
  try {
    return url ? new URL(url).origin : "";
  } catch {
    return "";
  }
}

/**
 * Fill the stats origin into dist/_headers' CSP, and serve those same headers from
 * `vite preview` so the e2e suite runs under the production policy.
 */
function pagesHeaders(statsUrl: string | undefined): Plugin {
  let headersFile = "";
  return {
    name: "crossed-wires-pages-headers",
    configResolved(config) {
      headersFile = path.resolve(config.root, config.build.outDir, "_headers");
    },
    closeBundle() {
      if (!fs.existsSync(headersFile)) return;
      const origin = statsOrigin(statsUrl);
      const text = fs.readFileSync(headersFile, "utf8");
      const filled = text.replace(
        "connect-src 'self' __STATS_ORIGIN__",
        origin ? `connect-src 'self' ${origin}` : "connect-src 'self'"
      );
      fs.writeFileSync(headersFile, filled);
    },
    configurePreviewServer(server) {
      if (!fs.existsSync(headersFile)) return;
      const rules = parseHeaders(fs.readFileSync(headersFile, "utf8"));
      server.middlewares.use((req, res, next) => {
        const pathname = (req.url ?? "/").split("?")[0] ?? "/";
        for (const rule of rules) {
          if (!rule.match.test(pathname)) continue;
          for (const [name, value] of rule.headers) res.setHeader(name, value);
        }
        next();
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, __dirname, "VITE_");
  return {
    base: "./",
    plugins: [react(), pagesHeaders(env.VITE_STATS_API_URL)],
    resolve: {
      alias: {
        "@crossed-wires/game-core": path.resolve(__dirname, "../game-core/src/index.ts"),
      },
    },
    build: {
      target: "es2022",
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes("node_modules/three")) {
              return "phone-3d";
            }
            return undefined;
          },
        },
      },
    },
    server: {
      fs: {
        allow: [path.resolve(__dirname, "..")],
      },
    },
  };
});
