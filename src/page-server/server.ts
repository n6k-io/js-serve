import { chmodSync, rmSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { Auth, TOKEN_PARAM } from "../auth/auth";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dataRoutes } from "../data/routes";
import { DataCore, sessionData } from "../data/core";
import { DataSession } from "../data/session";
import { computeSocket, lazyCompute } from "../data/compute";
import { DEFAULT_LAYOUT } from "../paths";
import { pageData } from "../render/page-data";
import { PageStore } from "./store";
import { nativeOrReason } from "../native";
import { OidcLogins } from "../auth/oidc";
import { offersSignIn } from "../auth/oidc-grants";
import { openLog, stderrLog } from "../log";
import { LoginTokens } from "../auth/login-tokens";
import { scopeOf } from "../auth/saved-logins";
import { SavedLogins } from "../auth/saved-logins";
import { CONTROL_PREFIX, CONTROL_PROTOCOL, PING_MS, readLock } from "./lock";
import { readBody } from "../data/query-route";
import { MAX_CHECK_MS } from "../render/report";
import { CALLBACK_PATH } from "../auth/sign-in";
import { SignInLinks } from "../auth/sign-in-links";
import {
  invalidatePageCss,
  send,
  startServer,
  type ServeOptions,
} from "../http/server";
import { messageOf } from "../errors";

type SetBody = { mdx: string };

const json = { "Content-Type": "application/json" };

export type PagesOptions = ServeOptions & {
  // Log file; stderr without one.
  logFile?: string;
  // Where mcp processes find this server; needs control.
  lock?: string;
  // The /_n6k/control/* API mcp processes use.
  serveControl: boolean;
  // Exit once no control connection has been held for the grace period.
  exitWhenIdle: boolean;
};

// The pages in options.pagesDir. Resolves once it has shut down: on a signal,
// or with exitWhenIdle when no control connections are left for the grace period.
export async function runPageServer(
  options: PagesOptions,
  version: string,
): Promise<void> {
  const auth = Auth.load();
  const grace = Number(process.env.N6K_UI_GRACE_MS ?? 30_000);
  let connections = 0;
  let timer: Timer | undefined;
  const log =
    options.logFile === undefined
      ? stderrLog("pages")
      : openLog(options.logFile, "pages");
  const saved = new SavedLogins();
  const logins = new OidcLogins(saved);
  const tokens = new LoginTokens(saved, log);
  const signInLinks = new SignInLinks();
  const hooks = {
    token: (url: string) => tokens.token(url),
    forget: (url: string) => tokens.forget(url),
    logout: async (url: string) => {
      tokens.forget(url);
      return saved.remove(scopeOf(url));
    },
    issuer: (url: string) => logins.status(url).then((s) => s?.issuer),
    offersSignIn,
    stamp: () => saved.stamp(),
    signInLink: async (url: string) => {
      if (!(await logins.status(url))) return;
      return signInLinks.link(url, server.url);
    },
  };
  // Without a config, pages have no data sources and the data tools are not served.
  const session =
    options.config === undefined
      ? new DataCore(
          () => ({ servers: {}, aliases: {} }),
          nativeOrReason(log),
          log,
          hooks,
          version,
        )
      : new DataSession(
          options.config,
          nativeOrReason(log),
          log,
          hooks,
          version,
        );
  const site = new PageStore(
    options.pagesDir ?? "pages",
    DEFAULT_LAYOUT,
    (key) => server.reload(key),
    () => session.sources(),
  );
  const reloadAll = () => {
    for (const key of site.list()) server.reload(key);
  };
  const redirectUri = () => new URL(CALLBACK_PATH, server.url).href;
  // Opens the page in a browser: the token is traded for a session there.
  const urlOf = (page: string) => {
    const url = new URL(`${page}/`, server.url);
    url.searchParams.set(TOKEN_PARAM, auth.pageToken(page));
    return url.href;
  };

  const hold = (req: IncomingMessage, res: ServerResponse) => {
    connections++;
    clearTimeout(timer);
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.write("connected\n");
    const ping = setInterval(() => res.write("ping\n"), PING_MS);
    req.on("close", () => {
      clearInterval(ping);
      connections--;
      idle();
    });
  };

  const setPage = async (
    key: string,
    req: IncomingMessage,
    res: ServerResponse,
  ) => {
    try {
      const { mdx }: SetBody = JSON.parse(await readBody(req));
      const page = await site.set(key, mdx);
      await pageData(page);
      invalidatePageCss(page);
      const check = await server.check(page);
      send(res, 200, JSON.stringify({ url: urlOf(key), check }), json);
    } catch (err) {
      log.error({ err }, "control route failed");
      send(res, 400, messageOf(err));
    }
  };

  const getPage = async (key: string, res: ServerResponse) => {
    const page = site.page(key);
    if (!page) return send(res, 404, `no page ${key}`);
    send(res, 200, await readFile(page.file, "utf8"));
  };

  const checkPage = async (key: string, url: URL, res: ServerResponse) => {
    const page = site.page(key);
    if (!page) return send(res, 404, `no page ${key}`);
    const waitMs = Number(url.searchParams.get("timeout_ms"));
    if (!Number.isInteger(waitMs) || waitMs <= 0 || waitMs > MAX_CHECK_MS)
      return send(res, 400, `timeout_ms: 1 to ${MAX_CHECK_MS}`);
    try {
      send(res, 200, JSON.stringify(await server.check(page, waitMs)), json);
    } catch (err) {
      log.error({ err }, "control route failed");
      send(res, 500, messageOf(err));
    }
  };

  const pageRoute = async (
    key: string,
    req: IncomingMessage,
    res: ServerResponse,
  ) => {
    if (req.method === "GET") return getPage(key, res);
    if (req.method === "PUT") return setPage(key, req, res);
    if (req.method !== "DELETE") return send(res, 405, "GET, PUT or DELETE");
    try {
      site.remove(key);
      send(res, 200, `removed ${key}`);
    } catch (err) {
      log.error({ err }, "control route failed");
      send(res, 404, messageOf(err));
    }
  };

  const dataRoute =
    session instanceof DataSession
      ? dataRoutes(session, reloadAll, log)
      : async (_route: string, _req: IncomingMessage, res: ServerResponse) =>
          send(res, 404, "no data config: start pages with --config");

  const pages = () =>
    JSON.stringify(
      site.list().map((page) => ({
        page,
        title: site.page(page)?.title ?? page,
        url: urlOf(page),
      })),
    );

  const control = async (
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ): Promise<boolean> => {
    if (!url.pathname.startsWith(CONTROL_PREFIX)) return false;
    if (!auth.isRoot(req)) {
      send(res, 403, "bad or missing control token");
      return true;
    }
    const route = url.pathname.slice(CONTROL_PREFIX.length);
    if (route !== "connect") {
      const start = performance.now();
      res.on("finish", () =>
        log.info(
          {
            method: req.method,
            route,
            status: res.statusCode,
            ms: Math.round(performance.now() - start),
          },
          "control",
        ),
      );
    }
    switch (route) {
      case "health": {
        send(res, 200, version);
        break;
      }
      case "clients": {
        send(res, 200, String(connections));
        break;
      }
      case "connect": {
        hold(req, res);
        break;
      }
      case "shutdown": {
        if (req.method !== "POST") {
          send(res, 405, "POST");
          break;
        }
        send(res, 200, "shutting down");
        setImmediate(() => void shutdown());
        break;
      }
      case "pages": {
        send(res, 200, pages(), json);
        break;
      }
      default: {
        if (route.startsWith("check/"))
          await checkPage(decodeURIComponent(route.slice(6)), url, res);
        else if (route.startsWith("pages/"))
          await pageRoute(decodeURIComponent(route.slice(6)), req, res);
        else if (route.startsWith("data/"))
          await dataRoute(route.slice(5), req, res, url);
        else send(res, 404, `no control route ${route}`);
      }
    }
    return true;
  };

  const server = await startServer(site, {
    ...options,
    auth,
    compute: lazyCompute(computeSocket()),
    accessToken: (url) => tokens.expiringToken(url),
    ...(options.serveControl && { control }),
    data: sessionData(session),
    signIn: (url) => logins.status(url),
    log,
    login: async (alias, key, returnTo) => {
      const url = site.page(key)?.dataSources().data[alias];
      if (!url) throw new Error(`no source ${alias} on page ${key}`);
      return logins.start(url, redirectUri(), returnTo);
    },
    loginHost: async (id) => logins.start(signInLinks.url(id), redirectUri()),
    logout: () => logins.logout(),
    callback: (params) => logins.callback(params),
  });
  const { lock } = options;
  if (lock !== undefined)
    writeFileSync(
      lock,
      JSON.stringify({
        pid: process.pid,
        port: server.port,
        url: server.url,
        version,
        protocol: CONTROL_PROTOCOL,
        started: Date.now(),
        config: options.config,
        pagesDir: site.dir,
      }),
      { mode: 0o600 },
    );
  if (lock !== undefined) chmodSync(lock, 0o600);
  // Spawned for mcp, stderr is the log file: the secret stays out of it.
  const open =
    lock === undefined
      ? `${server.url}?${TOKEN_PARAM}=${auth.root}`
      : server.url;
  console.error(`n6k-serve pages ${open} (${site.dir})`);
  log.info({ url: server.url, config: options.config, version }, "started");

  const stopped = Promise.withResolvers<void>();
  const shutdown = async () => {
    clearTimeout(timer);
    if (lock !== undefined && readLock(lock)?.pid === process.pid)
      rmSync(lock, { force: true });
    site.close();
    await server.stop();
    log.info("stopped");
    stopped.resolve();
  };
  const idle = () => {
    clearTimeout(timer);
    if (options.exitWhenIdle && connections === 0)
      timer = setTimeout(() => void shutdown(), grace);
  };
  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());
  idle();
  return stopped.promise;
}
