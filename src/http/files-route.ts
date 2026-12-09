import path from "node:path";
import { createReadStream } from "node:fs";
import { readFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { findFont } from "./assets";
import { SRC_DIR } from "../paths";
import { REFUSED } from "../auth/auth";
import { send, type Refused, type Site } from "./server";

export const SOURCE_PREFIX = "/_n6k/source/";
export const FAVICON = '<link rel="icon" href="/favicon.ico" />';
const FAVICON_FILE = path.join(SRC_DIR, "http", "favicon.ico");
const FONT_DIR = "/files/";

export function sourceUrl(key: string): string {
  return SOURCE_PREFIX + encodeURIComponent(key);
}

export async function serveSource(
  site: Site,
  res: ServerResponse,
  key: string,
  refused: Refused,
): Promise<void> {
  const name = decodeURIComponent(key);
  if (refused(name)) return send(res, 403, REFUSED);
  const page = site.page(name);
  if (!page) return send(res, 404, `no page ${key}`);
  send(res, 200, await readFile(page.file, "utf8"), {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
  });
}

export function serveFont(res: ServerResponse, pathname: string): boolean {
  const at = pathname.lastIndexOf(FONT_DIR);
  const font =
    at === -1 ? undefined : findFont(pathname.slice(at + FONT_DIR.length));
  if (!font) return false;
  res.writeHead(200, {
    "Content-Type": "font/woff2",
    "Cross-Origin-Resource-Policy": "same-origin",
  });
  createReadStream(font).pipe(res);
  return true;
}

export function serveFavicon(res: ServerResponse): void {
  res.writeHead(200, {
    "Content-Type": "image/x-icon",
    "Cross-Origin-Resource-Policy": "same-origin",
  });
  createReadStream(FAVICON_FILE).pipe(res);
}
