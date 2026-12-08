import type { ServerResponse } from "node:http";
import type { ViteDevServer } from "vite";
import { REFUSED } from "./isolation";
import { send, type ServeOptions, type Site } from "./server";
import { loginPage, signInsNeeded } from "./sign-in-route";
import { shell, withServerRender } from "./ssr";
import type { ServerData } from "./server-data";

export async function serveSite(
  vite: ViteDevServer,
  site: Site,
  options: ServeOptions,
  res: ServerResponse,
  url: URL,
  refused: () => boolean,
  data: ServerData,
): Promise<boolean> {
  const { pathname } = url;
  const resolved = site.resolve(pathname);
  if (resolved?.kind === "redirect") {
    res.writeHead(308, { Location: resolved.to });
    res.end();
    return true;
  }
  const html = { "Content-Type": "text/html; charset=utf-8" };
  if (resolved?.kind === "html") {
    send(res, 200, resolved.body, html);
    return true;
  }
  if (resolved?.kind !== "page" || resolved.rest !== "/") return false;
  if (refused()) {
    send(res, 403, REFUSED);
    return true;
  }
  const signIns = await signInsNeeded(options, resolved.page.dataSources());
  if (signIns.length > 0) {
    send(res, 200, loginPage(signIns, resolved.page.key, url.href), html);
    return true;
  }
  const base = await vite.transformIndexHtml(pathname, shell(resolved.page));
  const page = { page: resolved.page, search: url.search };
  send(
    res,
    200,
    (options.ssr ?? true)
      ? await withServerRender(vite, page, base, data)
      : base,
    html,
  );
  return true;
}
