import path from "node:path";
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { CLIENT_DIST, RENDER_DIR, SERVE_ROOT } from "../paths";

export const CLIENT_PREFIX = "/_n6k/client/";

const ROOT_CSS_SOURCE = path.join(RENDER_DIR, "globals.css");

const MANIFEST = path.join(CLIENT_DIST, "manifest.json");

const TYPES: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".css": "text/css; charset=utf-8",
  ".wasm": "application/wasm",
};

// Built-client entry per client source path, as URLs under CLIENT_PREFIX.
export type ClientEntries = Map<string, string>;

export function readClientEntries(): ClientEntries {
  if (!existsSync(MANIFEST))
    throw new Error(
      `no built client at ${CLIENT_DIST}: run bun run build, or pass --dev`,
    );
  const manifest: Record<string, { file: string; isEntry?: boolean }> =
    JSON.parse(readFileSync(MANIFEST, "utf8"));
  const entries: ClientEntries = new Map();
  for (const [source, chunk] of Object.entries(manifest)) {
    if (chunk.isEntry)
      entries.set(path.join(SERVE_ROOT, source), CLIENT_PREFIX + chunk.file);
  }
  if (entries.size === 0) throw new Error(`${MANIFEST}: no client entries`);
  return entries;
}

export function clientSource(layout: string): string {
  return path.join(RENDER_DIR, "client", `${path.basename(layout, ".tsx")}.ts`);
}

export function clientEntry(entries: ClientEntries, layout: string): string {
  const url = entries.get(clientSource(layout));
  if (!url)
    throw new Error(
      `no built client for layout ${path.relative(SERVE_ROOT, layout)}`,
    );
  return url;
}

// Path of the root CSS on this server.
export function rootCssPath(dev: boolean): string {
  if (dev)
    return (
      "/" + path.relative(SERVE_ROOT, ROOT_CSS_SOURCE).split(path.sep).join("/")
    );
  const url = readClientEntries().get(ROOT_CSS_SOURCE);
  if (!url) throw new Error("no built root CSS");
  return url;
}

// The n6k wasm extensions, where in-browser DuckDB's extension repository (the server's origin) puts them.
const WASM_EXTENSION = /^\/v[\d.]+\/wasm_(mvp|eh|threads)\/[\w.-]+\.wasm$/;

// Cached as immutable: entry and chunk names carry a content hash; manifest.json does not.
export function serveClient(res: ServerResponse, pathname: string): boolean {
  let name: string;
  if (WASM_EXTENSION.test(pathname)) name = pathname.slice(1);
  else if (pathname.startsWith(CLIENT_PREFIX))
    try {
      name = decodeURIComponent(pathname.slice(CLIENT_PREFIX.length));
    } catch {
      return false;
    }
  else return false;
  const file = path.join(CLIENT_DIST, path.normalize(name));
  // The HTML is the server's to fill (site-route.ts), not served as is.
  if (!file.startsWith(CLIENT_DIST + path.sep) || file.endsWith(".html"))
    return false;
  if (!existsSync(file) || !statSync(file).isFile()) return false;
  res.writeHead(200, {
    "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream",
    "Cache-Control": "public, max-age=31536000, immutable",
    // A cross-origin-isolated page may start a worker only from a script that sends this too.
    "Cross-Origin-Embedder-Policy": "require-corp",
  });
  createReadStream(file).pipe(res);
  return true;
}
