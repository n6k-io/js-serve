import path from "node:path";
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { CLIENT_DIST, RENDER_DIR, SERVE_ROOT } from "../paths";

export const CLIENT_PREFIX = "/_n6k/client/";

export const ROOT_CSS_SOURCE = path.join(RENDER_DIR, "globals.css");

const MANIFEST = path.join(CLIENT_DIST, "manifest.json");

const TYPES: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".css": "text/css; charset=utf-8",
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

// Sets the React the built client takes from globalThis; the MCP panel's loader sets its own.
export function reactEntry(entries: ClientEntries): string {
  const url = entries.get(path.join(RENDER_DIR, "client", "react.ts"));
  if (!url) throw new Error("no built client react entry");
  return url;
}

export function rootCssEntry(entries: ClientEntries): string {
  const url = entries.get(ROOT_CSS_SOURCE);
  if (!url) throw new Error("no built root CSS");
  return url;
}

// Path of the root CSS on this server.
export const rootCssPath = (dev: boolean) =>
  dev
    ? "/" + path.relative(SERVE_ROOT, ROOT_CSS_SOURCE).split(path.sep).join("/")
    : rootCssEntry(readClientEntries());

// Cached as immutable: entry and chunk names carry a content hash; manifest.json does not.
export function serveClient(res: ServerResponse, pathname: string): boolean {
  if (!pathname.startsWith(CLIENT_PREFIX)) return false;
  let name: string;
  try {
    name = decodeURIComponent(pathname.slice(CLIENT_PREFIX.length));
  } catch {
    return false;
  }
  const file = path.join(CLIENT_DIST, path.normalize(name));
  if (!file.startsWith(CLIENT_DIST + path.sep)) return false;
  if (!existsSync(file) || !statSync(file).isFile()) return false;
  res.writeHead(200, {
    "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream",
    "Cache-Control": "public, max-age=31536000, immutable",
  });
  createReadStream(file).pipe(res);
  return true;
}
