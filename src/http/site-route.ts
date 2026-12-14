import path from "node:path";
import { readFile } from "node:fs/promises";
import type { ServerResponse } from "node:http";
import { SERVE_ROOT } from "../paths";
import { ANY_PAGE } from "../auth/auth";
import {
  send,
  type Refused,
  type ServedPage,
  type Serving,
  type Site,
} from "./server";
import { createElement } from "react";
import {
  docPage,
  loginPage,
  signInsNeeded,
  tokenPage,
} from "../auth/sign-in-route";
import { PageListView } from "../auth/sign-in-view";
import { withServerRender } from "../render/ssr";
import { builtModules, type SsrLoader } from "../render/ssr-modules";
import type { ServerData } from "../data/server-data";
import { clientEntry, type ClientEntries } from "./client-route";
import {
  builtHtml,
  fillHtml,
  layoutHtml,
  pageHead,
  type Fills,
  type HtmlName,
} from "../render/html";
import { codeOf } from "../errors";

// How a page's HTML is made: a document from HTML_DIR, Vite's tags added, then filled; and the modules its server render runs.
export type PageRender = {
  load: SsrLoader;
  html: (name: HtmlName, fills: Fills) => Promise<string>;
  // Source of the module served at START_PREFIX for a page with this layout.
  start: (layout: string) => string;
};

// Cross-origin isolation, which the in-browser DuckDB needs; without it the page takes the compute path.
const ISOLATED = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

const scriptJson = (value: string) =>
  JSON.stringify(value).replaceAll("<", String.raw`\u003c`);

async function readBuilt(name: HtmlName): Promise<string> {
  try {
    return await readFile(builtHtml(name), "utf8");
  } catch (err) {
    if (codeOf(err) !== "ENOENT") throw err;
    throw new Error(
      `no built ${path.relative(SERVE_ROOT, builtHtml(name))}: run bun run build, or pass --dev`,
      { cause: err },
    );
  }
}

export function builtRender(entries: ClientEntries): PageRender {
  const built = new Map<HtmlName, Promise<string>>();
  return {
    load: builtModules,
    html: async (name, fills) => {
      let html = built.get(name);
      if (!html) {
        built.set(name, (html = readBuilt(name)));
        html.catch(() => built.delete(name));
      }
      return fillHtml(await html, fills);
    },
    start: (layout) =>
      `export { start } from ${scriptJson(clientEntry(entries, layout))};\n`,
  };
}

export const pageShell = (render: PageRender, page: ServedPage) =>
  render.html(layoutHtml(page.layout), {
    title: page.title,
    head: pageHead(page.key),
  });

export function serveStart(
  site: Site,
  render: PageRender,
  res: ServerResponse,
  key: string,
): void {
  const page = site.page(decodeURIComponent(key));
  if (!page) return send(res, 404, `no page ${key}`);
  send(res, 200, render.start(page.layout), {
    "Content-Type": "text/javascript; charset=utf-8",
    "Cache-Control": "no-store",
  });
}

export async function serveSite(
  render: PageRender,
  site: Site,
  options: Serving,
  res: ServerResponse,
  url: URL,
  refused: Refused,
  data: ServerData,
  port: number,
): Promise<boolean> {
  const { pathname } = url;
  const resolved = site.resolve(pathname);
  if (!resolved || (resolved.kind === "page" && resolved.rest !== "/"))
    return false;
  const key = resolved.kind === "page" ? resolved.page.key : undefined;
  if (refused(resolved.kind === "redirect" ? ANY_PAGE : key)) {
    send(res, 403, await tokenPage(render, url), {
      "Content-Type": "text/html; charset=utf-8",
    });
    return true;
  }
  if (resolved.kind === "redirect") {
    res.writeHead(308, { Location: resolved.to + url.search });
    res.end();
    return true;
  }
  if (options.auth.exchange(res, url, port)) return true;
  const html = { "Content-Type": "text/html; charset=utf-8" };
  if (resolved.kind === "listing") {
    send(
      res,
      200,
      await docPage(
        render,
        "n6k-serve",
        createElement(PageListView, { pages: resolved.pages }),
      ),
      html,
    );
    return true;
  }
  const signIns = await signInsNeeded(
    data,
    resolved.page.key,
    resolved.page.dataSources(),
  );
  if (signIns.length > 0) {
    send(
      res,
      200,
      await loginPage(render, signIns, resolved.page.key, url.href),
      html,
    );
    return true;
  }
  const base = await pageShell(render, resolved.page);
  const page = { page: resolved.page, search: url.search };
  send(
    res,
    200,
    (options.ssr ?? true)
      ? await withServerRender(render.load, page, base, data)
      : base,
    { ...html, ...ISOLATED },
  );
  return true;
}
