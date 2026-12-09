import path from "node:path";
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
import { loginPage, signInsNeeded, tokenPage } from "../auth/sign-in-route";
import { shell, withServerRender } from "../render/ssr";
import { builtModules, type SsrLoader } from "../render/ssr-modules";
import type { ServerData } from "../data/server-data";
import {
  clientEntry,
  reactEntry,
  rootCssEntry,
  type ClientEntries,
} from "./client-route";

// How a page's HTML is made: its shell with the client script, and the modules its server render runs.
export type PageRender = {
  load: SsrLoader;
  // URL of the Vite-built globals.css.
  rootCss: string;
  shell: (pathname: string, page: ServedPage) => Promise<string>;
  // Source of the module served at START_PREFIX for a page with this layout.
  start: (layout: string) => string;
  // A <script> running the client module at this source path, with the client's React.
  module: (source: string) => string;
};

const scriptJson = (value: string) =>
  JSON.stringify(value).replaceAll("<", String.raw`\u003c`);

export function builtRender(entries: ClientEntries): PageRender {
  const rootCss = rootCssEntry(entries);
  return {
    load: builtModules,
    rootCss,
    shell: async (_pathname, page) =>
      shell(
        page,
        `<script type="module">import ${scriptJson(reactEntry(entries))};
import { start } from ${scriptJson(clientEntry(entries, page.layout))};
start(${scriptJson(page.key)});</script>`,
        rootCss,
      ),
    start: (layout) =>
      `export { start } from ${scriptJson(clientEntry(entries, layout))};\n`,
    module: (source) => {
      const url = entries.get(source);
      if (!url)
        throw new Error(
          `no built client for ${path.relative(SERVE_ROOT, source)}`,
        );
      return `<script type="module">import ${scriptJson(reactEntry(entries))};
import ${scriptJson(url)};</script>`;
    },
  };
}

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
    send(res, 403, tokenPage(url), {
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
  if (resolved.kind === "html") {
    send(res, 200, resolved.body, html);
    return true;
  }
  const signIns = await signInsNeeded(
    data,
    resolved.page.key,
    resolved.page.dataSources(),
  );
  if (signIns.length > 0) {
    send(res, 200, loginPage(signIns, resolved.page.key, url.href), html);
    return true;
  }
  const base = await render.shell(pathname, resolved.page);
  const page = { page: resolved.page, search: url.search };
  send(
    res,
    200,
    (options.ssr ?? true)
      ? await withServerRender(render.load, page, base, data)
      : base,
    html,
  );
  return true;
}
