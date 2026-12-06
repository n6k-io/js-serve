import { realpathSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer, type Plugin, type ViteDevServer } from "vite";
import react from "@vitejs/plugin-react";
import {
  bundleN6kDuckDB,
  crossOriginIsolation,
  n6kWasmExtensions,
} from "@n6k.io/build/vite";
import {
  SOURCE_PREFIX,
  serveFavicon,
  serveFont,
  serveSource,
} from "./files-route";
import {
  SECRET_MESSAGES,
  SECRET_PARAM,
  refusalPage,
  sameSecret,
  secretCookie,
  secretProblem,
  type SecretProblem,
} from "./secret";
import { SERVE_NODE_MODULES, SERVE_ROOT, SRC_DIR } from "./paths";
import { shell, withServerRender } from "./ssr";
import { serverData, type ServerData } from "./ssr-data";
import { stderrLogger } from "./vite-log";
import {
  RELOAD_EVENT,
  cssId,
  entryId,
  n6kServePlugins,
  type PageSource,
} from "./vite-plugin";

export type ServedPage = PageSource & { title: string };

export type Resolved =
  | { kind: "page"; page: ServedPage; rest: string }
  | { kind: "redirect"; to: string }
  | { kind: "html"; body: string };

export type Site = {
  resolve: (pathname: string) => Resolved | undefined;
  page: (key: string) => ServedPage | undefined;
};

export type ServeOptions = {
  hostname: string;
  port: number;
  origins: string[];
  token?: (alias: string) => Promise<string> | undefined;
  secret?: string;
  ssr?: boolean;
};

export type Address = { url: string; port: number };

// Vite without a port: pages build, check and render server-side; `listen` opens the port once.
export type PageServer = {
  vite: ViteDevServer;
  data: ServerData | undefined;
  listen: () => Promise<Address>;
  stop: () => Promise<void>;
};

export type Server = PageServer & Address;

export const TOKEN_PREFIX = "/_n6k/token/";
export function send(
  res: ServerResponse,
  status: number,
  body: string,
  headers: Record<string, string> = {},
): void {
  res.writeHead(status, { "Content-Type": "text/plain", ...headers });
  res.end(body);
}

function redirectWithSecret(
  res: ServerResponse,
  url: URL,
  cookie: string,
  secret: string,
): void {
  if (!sameSecret(url.searchParams.get(SECRET_PARAM), secret))
    return send(res, 403, "wrong secret");
  url.searchParams.delete(SECRET_PARAM);
  res.writeHead(303, {
    Location: url.pathname + url.search,
    "Set-Cookie": `${cookie}=${secret}; Path=/; HttpOnly; SameSite=Lax`,
  });
  res.end();
}

async function serveToken(
  options: ServeOptions,
  res: ServerResponse,
  alias: string,
  refused: () => SecretProblem | undefined,
): Promise<void> {
  const problem = refused();
  if (problem) return send(res, 403, SECRET_MESSAGES[problem]);
  const pending = options.token?.(alias);
  if (!pending) return send(res, 404, `no token for ${alias}`);
  try {
    send(res, 200, await pending, { "Cache-Control": "no-store" });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`token for ${alias}: ${message}`);
    send(res, 502, message);
  }
}

async function serveSite(
  vite: ViteDevServer,
  site: Site,
  res: ServerResponse,
  url: URL,
  refused: () => SecretProblem | undefined,
  data: ServerData | undefined,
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
  const problem = refused();
  if (problem) {
    send(res, 403, refusalPage(problem), html);
    return true;
  }
  const base = await vite.transformIndexHtml(pathname, shell(resolved.page));
  const page = { page: resolved.page, search: url.search };
  send(
    res,
    200,
    data ? await withServerRender(vite, page, base, data) : base,
    html,
  );
  return true;
}

function routes(
  site: Site,
  options: ServeOptions,
  port: () => number,
  data: ServerData | undefined,
): Plugin {
  const logged = new Set<SecretProblem>();
  const refused = (
    req: IncomingMessage,
    cookie: string,
  ): SecretProblem | undefined => {
    if (options.secret === undefined) return undefined;
    const problem = secretProblem(req, cookie, options.secret);
    if (problem && !logged.has(problem)) {
      logged.add(problem);
      console.error(SECRET_MESSAGES[problem]);
    }
    return problem;
  };
  const handle = async (
    vite: ViteDevServer,
    req: IncomingMessage,
    res: ServerResponse,
    next: () => void,
  ): Promise<void> => {
    const url = new URL(req.url ?? "/", "http://n6k");
    const { pathname } = url;
    const cookie = secretCookie(port());
    if (options.secret !== undefined && url.searchParams.has(SECRET_PARAM))
      return redirectWithSecret(res, url, cookie, options.secret);
    const check = () => refused(req, cookie);
    if (pathname.startsWith(TOKEN_PREFIX))
      return serveToken(
        options,
        res,
        pathname.slice(TOKEN_PREFIX.length),
        check,
      );
    if (pathname.startsWith(SOURCE_PREFIX))
      return serveSource(
        site,
        res,
        pathname.slice(SOURCE_PREFIX.length),
        check,
      );
    if (pathname === "/favicon.ico") return serveFavicon(res);
    if (await serveSite(vite, site, res, url, check, data)) return;
    if (serveFont(res, pathname)) return;
    const problem = check();
    if (problem) return send(res, 403, SECRET_MESSAGES[problem]);
    next();
  };

  return {
    name: "n6k-serve-routes",
    configureServer(vite) {
      vite.middlewares.use((req, res, next) => {
        handle(vite, req, res, next).catch(next);
      });
    },
  };
}

export async function createPageServer(
  site: Site,
  options: ServeOptions,
): Promise<PageServer> {
  let port = options.port;
  const data = (options.ssr ?? true) ? serverData(options.token) : undefined;
  const vite = await createServer({
    root: SERVE_ROOT,
    configFile: false,
    envDir: false,
    publicDir: false,
    appType: "custom",
    clearScreen: false,
    customLogger: stderrLogger(),
    plugins: [
      crossOriginIsolation(),
      routes(site, options, () => port, data),
      bundleN6kDuckDB(),
      n6kWasmExtensions(),
      ...n6kServePlugins(site.page),
      react({ include: /\.(mdx|[jt]sx?)$/ }),
    ],
    resolve: { dedupe: ["react", "react-dom"] },
    optimizeDeps: {
      entries: [`${SRC_DIR}/root.tsx`, `${SRC_DIR}/mdx-components.tsx`],
      include: ["react", "react-dom/client", "react/jsx-dev-runtime", "shiki"],
    },
    server: {
      host: options.hostname,
      port: options.port,
      strictPort: true,
      ...(options.origins.length > 0 && { cors: { origin: options.origins } }),
      fs: { allow: [SERVE_ROOT, ...SERVE_NODE_MODULES] },
    },
  });
  let address: Promise<Address> | undefined;
  const open = async (): Promise<Address> => {
    await vite.listen();
    const bound = vite.httpServer?.address();
    if (!bound || typeof bound === "string")
      throw new Error("vite: no TCP address after listen");
    port = bound.port;
    const url =
      vite.resolvedUrls?.local[0] ?? `http://${options.hostname}:${port}/`;
    return { url, port };
  };
  return {
    vite,
    data,
    listen: () => (address ??= open()),
    stop: async () => {
      data?.stop();
      await vite.close();
    },
  };
}

export async function startServer(
  site: Site,
  options: ServeOptions,
): Promise<Server> {
  const server = await createPageServer(site, options);
  return { ...server, ...(await server.listen()) };
}

function invalidate(server: PageServer, key: string): void {
  const { moduleGraph } = server.vite.environments.client;
  for (const id of [entryId(key), cssId(key)]) {
    const mod = moduleGraph.getModuleById(id);
    if (mod) moduleGraph.invalidateModule(mod);
  }
}

export function reloadPage(server: PageServer, key: string): void {
  invalidate(server, key);
  server.vite.environments.client.hot.send(RELOAD_EVENT, key);
}

// Surfaces compile and import-resolution errors across the page's own import
// graph without a browser; Vite only warms nested imports, unawaited. Starting
// from the entry lets import analysis mark the page file as servable. The file
// may have just been written, ahead of the watcher event that would invalidate it.
export async function checkPage(
  server: PageServer,
  page: ServedPage,
): Promise<void> {
  const client = server.vite.environments.client;
  const { moduleGraph } = client;
  for (const mod of moduleGraph.getModulesByFile(realpathSync(page.file)) ?? [])
    moduleGraph.invalidateModule(mod);
  const seen = new Set<string>();
  const visit = async (url: string): Promise<void> => {
    if (seen.has(url) || url.includes("/node_modules/")) return;
    seen.add(url);
    await client.transformRequest(url);
    const mod = await moduleGraph.getModuleByUrl(url);
    await Promise.all(
      [...(mod?.importedModules ?? [])].map((dep) => visit(dep.url)),
    );
  };
  await visit(entryId(page.key));
}
