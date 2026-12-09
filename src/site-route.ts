import type { ServerResponse } from "node:http";
import type { ViteDevServer } from "vite";
import { ANY_PAGE } from "./auth";
import { send, type Refused, type Serving, type Site } from "./server";
import { loginPage, signInsNeeded, tokenPage } from "./sign-in-route";
import { shell, withServerRender } from "./ssr";
import { viteModules } from "./ssr-modules";
import type { ServerData } from "./server-data";

export async function serveSite(
  vite: ViteDevServer,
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
  const base = await vite.transformIndexHtml(pathname, shell(resolved.page));
  const page = { page: resolved.page, search: url.search };
  send(
    res,
    200,
    (options.ssr ?? true)
      ? await withServerRender(viteModules(vite), page, base, data)
      : base,
    html,
  );
  return true;
}
