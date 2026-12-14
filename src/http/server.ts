import type { IncomingMessage, ServerResponse } from "node:http";
import type { ViteDevServer } from "vite";
import {
  SOURCE_PREFIX,
  serveFavicon,
  serveFont,
  serveSource,
} from "./files-route";
import { invalidateCss, realPath } from "../render/css";
import { PageEvents, serveCss } from "./events-route";
import { ANY_PAGE, type Auth } from "../auth/auth";
import type { Logger } from "../log";
import type { LoginStatus } from "../auth/oidc";
import {
  AUTH_PREFIX,
  CALLBACK_PATH,
  LOGOUT_PATH,
  LOGIN_PREFIX,
  SIGN_IN_PREFIX,
  STATUS_PREFIX,
} from "../auth/sign-in";
import {
  serveAuth,
  serveCallback,
  serveLogout,
  serveLogin,
  serveSignIns,
  serveStatus,
} from "../auth/sign-in-route";
import { serveSite, serveStart, type PageRender } from "./site-route";
import { serveDev } from "./dev-panel-route";
import { servePanelLog } from "./panel-log-route";
import { startHttpServer } from "./listen";
import { PAGE_PREFIX, servePageData } from "./page-route";
import { checkRender, type RenderCheck } from "../render/ssr";
import type { SsrLoader } from "../render/ssr-modules";
import { serveQuery } from "../data/query-route";
import { QUERY_PREFIX } from "../data/query-wire";
import { NO_DATA, type ServerData } from "../data/server-data";
import { serveAccessToken, type AccessToken } from "./access-token-route";
import {
  ACCESS_TOKEN_PREFIX,
  CSS_PREFIX,
  EVENTS_PREFIX,
  PANEL_LOG_PATH,
  START_PREFIX,
} from "../request";
import type { PageSource } from "../render/vite-plugin";

export type ServedPage = PageSource & { title: string };

// True when the request may not reach the page's (or, without one, the server's) routes.
export type Refused = (page?: string | typeof ANY_PAGE) => boolean;

type Resolved =
  | { kind: "page"; page: ServedPage; rest: string }
  | { kind: "redirect"; to: string }
  | { kind: "listing"; pages: string[] };

export type Site = {
  resolve: (pathname: string) => Resolved | undefined;
  page: (key: string) => ServedPage | undefined;
  list: () => string[];
};

export type ServeOptions = {
  hostname: string;
  port: number;
  origins: string[];
  // Undefined when the server at url offers no sign-in.
  signIn?: (url: string) => Promise<LoginStatus | undefined>;
  log?: Logger;
  ssr?: boolean;
  // Vite serves the client from source, with hot reload.
  dev?: boolean;
  // Resolves to the issuer's authorize URL.
  login?: (alias: string, page: string, returnTo?: string) => Promise<string>;
  // Resolves a sign-in link's id to the issuer's authorize URL.
  loginHost?: (id: string) => Promise<string>;
  // Resolves to who signed in.
  callback?: (
    params: URLSearchParams,
  ) => Promise<{ user: string; returnTo?: string }>;
  logout?: () => Promise<void>;
  // Where pages read their data; none without it.
  data?: ServerData;
  // The page server's data config; the default is mcpConfigFile().
  config?: string;
  // The page server's .mdx pages; the default is mcpPagesDir().
  pagesDir?: string;
  // A page's browser fetches access tokens for its sources here; no route without it.
  accessToken?: AccessToken;
  // The compute DuckDB's Unix socket, opened on first use and disposed on stop; no compute route without it.
  compute?: { socket: () => Promise<string>; dispose: () => void };
  // Runs before every other route; true when it answered the request.
  control?: (
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ) => Promise<boolean>;
};

// What a running server needs beyond its options: the user's root secret.
export type Serving = ServeOptions & { auth: Auth };

// The started HTTP server; with --dev, vite is mounted on it as middleware.
export type Listening = {
  url: string;
  port: number;
  vite?: ViteDevServer;
  load: SsrLoader;
  close: () => Promise<void>;
};

export type Server = {
  url: string;
  port: number;
  vite?: ViteDevServer;
  reload: (key: string) => void;
  check: (page: ServedPage, waitMs?: number) => Promise<RenderCheck>;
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

// Vite's own modules, static files and page reload/CSS fetches; logging them would bury page and query requests.
const isAsset = (pathname: string) =>
  pathname.startsWith("/@") ||
  pathname.startsWith(EVENTS_PREFIX) ||
  pathname.startsWith(CSS_PREFIX) ||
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

export function routeHandler(
  site: Site,
  options: Serving,
  data: ServerData,
  events: PageEvents,
  render: PageRender,
): (
  req: IncomingMessage,
  res: ServerResponse,
  next: () => void,
) => Promise<void> {
  // Routes that take the page key after their prefix.
  const keyed: [
    string,
    (
      res: ServerResponse,
      key: string,
      refused: Refused,
    ) => Promise<void> | void,
  ][] = [
    [
      PAGE_PREFIX,
      (res, key, refused) => servePageData(site, res, key, refused),
    ],
    [EVENTS_PREFIX, (res, key, refused) => events.serve(res, key, refused)],
    [CSS_PREFIX, (res, key, refused) => serveCss(site, res, key, refused)],
    [START_PREFIX, (res, key) => serveStart(site, render, res, key)],
    [
      ACCESS_TOKEN_PREFIX,
      (res, key, refused) =>
        serveAccessToken(site, options.accessToken, res, key, refused),
    ],
    [
      SOURCE_PREFIX,
      (res, key, refused) => serveSource(site, res, key, refused),
    ],
  ];
  return async (req, res, next) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "n6k"}`);
    res.setHeader("Referrer-Policy", "no-referrer");
    if (options.control && (await options.control(req, res, url))) return;
    const { pathname } = url;
    if (options.log && !isAsset(pathname))
      logRequest(options.log, req, res, pathname);
    const port = req.socket.localPort ?? 0;
    const check: Refused = (page) => !options.auth.allows(req, url, port, page);
    if (pathname.startsWith(LOGIN_PREFIX))
      return serveLogin(options, res, url, check);
    if (pathname.startsWith(AUTH_PREFIX)) return serveAuth(options, res, url);
    if (pathname === CALLBACK_PATH)
      return serveCallback(options, render, res, url);
    const anyPage = () => check(ANY_PAGE);
    const exact = {
      [LOGOUT_PATH]: () => serveLogout(options, req, res, anyPage),
      [PANEL_LOG_PATH]: () => servePanelLog(options.log, req, res, anyPage),
    }[pathname];
    if (exact) return exact();
    const route = keyed.find(([prefix]) => pathname.startsWith(prefix));
    if (route) return route[1](res, pathname.slice(route[0].length), check);
    if (pathname.startsWith(SIGN_IN_PREFIX))
      return serveSignIns(site, data, res, pathname, check);
    if (pathname.startsWith(STATUS_PREFIX))
      return serveStatus(site, options, data, res, pathname, check);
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
    if (await serveDev(site, options, render, res, url, port, check)) return;
    if (await serveSite(render, site, options, res, url, check, data, port))
      return;
    if (serveFont(res, pathname)) return;
    next();
  };
}

export async function startServer(
  site: Site,
  options: Serving,
): Promise<Server> {
  const data = options.data ?? NO_DATA;
  const events = new PageEvents(site);
  const listening = await startHttpServer(site, options, data, events);
  return {
    url: listening.url,
    port: listening.port,
    vite: listening.vite,
    reload: (key) => {
      const page = site.page(key);
      if (page) invalidateCss(realPath(page.file));
      events.reload(key);
    },
    check: (page, waitMs) => checkRender(listening.load, page, data, waitMs),
    stop: async () => {
      events.close();
      data.stop();
      await listening.close();
      options.compute?.dispose();
    },
  };
}

// The page's CSS is built from its file, which may have just been written,
// ahead of the watcher event that would invalidate it.
export function invalidatePageCss(page: ServedPage): void {
  invalidateCss(realPath(page.file));
}
