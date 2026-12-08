import { realpathSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer, type Plugin, type ViteDevServer } from "vite";
import { bundleN6kDuckDB } from "@n6k.io/build/vite";
import {
  SOURCE_PREFIX,
  serveFavicon,
  serveFont,
  serveSource,
} from "./files-route";
import { crossSite } from "./isolation";
import type { Logger } from "./log";
import type { LoginStatus } from "./oidc";
import {
  CALLBACK_PATH,
  LOGOUT_PATH,
  LOGIN_PREFIX,
  SIGN_IN_PREFIX,
  STATUS_PREFIX,
} from "./sign-in";
import {
  serveCallback,
  serveLogout,
  serveLogin,
  serveSignIns,
  serveStatus,
} from "./sign-in-route";
import { serveSite } from "./site-route";
import { checkRender } from "./ssr";
import { SERVE_NODE_MODULES, SERVE_ROOT } from "./paths";
import { serveQuery } from "./query-route";
import { QUERY_PREFIX } from "./query-wire";
import { serverData, type ServerData, type TokenSource } from "./ssr-data";
import { stderrLogger } from "./vite-log";
import {
  RELOAD_EVENT,
  cssId,
  entryId,
  N6K_OPTIMIZE_DEPS,
  N6K_RESOLVE,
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
  // Undefined when the server at url offers no sign-in.
  signIn?: (url: string) => Promise<LoginStatus | undefined>;
  // Access tokens for sources without their own; see LoginTokens.
  logins?: TokenSource;
  log?: Logger;
  // Lets the MCP panel, on its host's origin, read the data routes.
  viewKey?: string;
  ssr?: boolean;
  // login resolves to the issuer's authorize URL; callback to who signed in.
  login?: (alias: string, page: string, returnTo?: string) => Promise<string>;
  callback?: (
    params: URLSearchParams,
  ) => Promise<{ user: string; returnTo?: string }>;
  logout?: () => Promise<void>;
  // Replaces the per-page databases built from each page's sources.
  data?: ServerData;
  // The page server's data config; the default is mcpConfigFile().
  config?: string;
  // Runs before every other route; true when it answered the request.
  control?: (
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ) => Promise<boolean>;
};

export type Server = {
  url: string;
  port: number;
  vite: ViteDevServer;
  check: (page: ServedPage) => Promise<string[]>;
  forget: (key: string) => void;
  stop: () => Promise<void>;
};

export function send(
  res: ServerResponse,
  status: number,
  body: string,
  headers: Record<string, string> = {},
): void {
  res.writeHead(status, { "Content-Type": "text/plain", ...headers });
  res.end(body);
}

// Vite's own modules and static files; logging them would bury page and query requests.
const isAsset = (pathname: string) =>
  pathname.startsWith("/@") ||
  pathname.startsWith("/node_modules/") ||
  /\.[a-z0-9]+$/i.test(pathname);

let nextRequest = 0;

// Logged when it arrives as well as when it ends, so a request that never ends still shows.
function logRequest(
  log: Logger,
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
): void {
  const id = ++nextRequest;
  const start = performance.now();
  const ms = () => Math.round(performance.now() - start);
  log.info({ request: id, method: req.method, path: pathname }, "request");
  res.on("finish", () =>
    log.info({ request: id, status: res.statusCode, ms: ms() }, "response"),
  );
  res.on("close", () => {
    if (!res.writableFinished)
      log.warn({ request: id, ms: ms() }, "request closed before a response");
  });
}

function routes(site: Site, options: ServeOptions, data: ServerData): Plugin {
  const handle = async (
    vite: ViteDevServer,
    req: IncomingMessage,
    res: ServerResponse,
    next: () => void,
  ): Promise<void> => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "n6k"}`);
    if (options.control && (await options.control(req, res, url))) return;
    const { pathname } = url;
    if (options.log && !isAsset(pathname))
      logRequest(options.log, req, res, pathname);
    const check = () => crossSite(req, options.viewKey);
    if (pathname.startsWith(LOGIN_PREFIX))
      return serveLogin(options, res, url, check);
    if (pathname === CALLBACK_PATH) return serveCallback(options, res, url);
    if (pathname === LOGOUT_PATH) return serveLogout(options, req, res, check);
    if (pathname.startsWith(SIGN_IN_PREFIX))
      return serveSignIns(site, options, res, pathname, check);
    if (pathname.startsWith(STATUS_PREFIX))
      return serveStatus(site, options, data, res, pathname, check);
    if (pathname.startsWith(SOURCE_PREFIX))
      return serveSource(
        site,
        res,
        pathname.slice(SOURCE_PREFIX.length),
        check,
      );
    if (pathname.startsWith(QUERY_PREFIX))
      return serveQuery(
        site,
        data,
        req,
        res,
        pathname.slice(QUERY_PREFIX.length),
        check,
      );
    if (pathname === "/favicon.ico") return serveFavicon(res);
    if (await serveSite(vite, site, options, res, url, check, data)) return;
    if (serveFont(res, pathname)) return;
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

export async function startServer(
  site: Site,
  options: ServeOptions,
): Promise<Server> {
  const data = options.data ?? serverData(options.logins, options.log);
  const vite = await createServer({
    root: SERVE_ROOT,
    cacheDir: process.env.N6K_VITE_CACHE_DIR,
    configFile: false,
    envDir: false,
    publicDir: false,
    appType: "custom",
    clearScreen: false,
    customLogger: stderrLogger(),
    // @n6k.io/runtime's index imports its browser DuckDB root, which needs the bundle module.
    plugins: [
      routes(site, options, data),
      bundleN6kDuckDB(),
      ...n6kServePlugins(site.page),
    ],
    resolve: N6K_RESOLVE,
    optimizeDeps: N6K_OPTIMIZE_DEPS,
    server: {
      host: options.hostname,
      port: options.port,
      strictPort: true,
      ...(options.origins.length > 0 && {
        cors: {
          origin: options.origins.includes("*") ? "*" : options.origins,
        },
      }),
      fs: { allow: [SERVE_ROOT, ...SERVE_NODE_MODULES] },
    },
  });
  await vite.listen();
  const address = vite.httpServer?.address();
  if (!address || typeof address === "string")
    throw new Error("vite: no TCP address after listen");
  const { port } = address;
  const url =
    vite.resolvedUrls?.local[0] ?? `http://${options.hostname}:${port}/`;
  return {
    url,
    port,
    vite,
    check: (page) => checkRender(vite, page, data),
    forget: (key) => data.forget(key),
    stop: async () => {
      data.stop();
      await vite.close();
    },
  };
}

function invalidate(server: Server, key: string): void {
  const { moduleGraph } = server.vite.environments.client;
  for (const id of [entryId(key), cssId(key)]) {
    const mod = moduleGraph.getModuleById(id);
    if (mod) moduleGraph.invalidateModule(mod);
  }
}

export function reloadPage(server: Server, key: string): void {
  invalidate(server, key);
  server.vite.environments.client.hot.send(RELOAD_EVENT, key);
}

// Surfaces compile and import-resolution errors across the page's own import
// graph without a browser; Vite only warms nested imports, unawaited. Starting
// from the entry lets import analysis mark the page file as servable. The file
// may have just been written, ahead of the watcher event that would invalidate it.
export async function checkPage(
  server: Server,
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
