import { rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { dataRoutes } from "./data-routes";
import { DataSession, sessionData } from "./data-session";
import { DEFAULT_LAYOUT, mcpConfigFile, mcpPagesDir } from "./paths";
import { PageStore } from "./page-store";
import { loadNative, type Native } from "./ssr-data";
import { OidcLogins } from "./oidc";
import { SERVER_LOG, openLog } from "./log";
import { LoginTokens } from "./login-tokens";
import { scopeOf } from "./saved-logins";
import { SavedLogins } from "./saved-logins";
import { CONTROL_PREFIX, LOCK, PING_MS, readLock } from "./page-lock";
import { readBody } from "./query-route";
import { CALLBACK_PATH } from "./sign-in";
import {
  checkPage,
  reloadPage,
  send,
  startServer,
  type ServeOptions,
} from "./server";

type SetBody = { mdx: string };

const json = { "Content-Type": "application/json" };

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function random(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
    "base64url",
  );
}

// The one HTTP server shared by every `n6k-serve mcp` process; they find it through LOCK.
// Resolves once it has shut down: on a signal, or with exitWhenIdle when no connections are left for the grace period.
export async function runPageServer(
  options: ServeOptions,
  version: string,
  exitWhenIdle: boolean,
): Promise<void> {
  const token = random();
  const viewKey = random();
  const grace = Number(process.env.N6K_UI_GRACE_MS ?? 30_000);
  let connections = 0;
  let timer: Timer | undefined;
  const log = openLog(SERVER_LOG, "pages");
  const saved = new SavedLogins();
  const logins = new OidcLogins(saved);
  const tokens = new LoginTokens(saved, log);
  let native: Promise<Native | string> | undefined;
  const session = new DataSession(
    options.config ?? mcpConfigFile(),
    () =>
      (native ??= loadNative().catch((err: unknown) => {
        log.error({ err }, "native DuckDB unavailable");
        return `native DuckDB unavailable: ${messageOf(err)}`;
      })),
    log,
    {
      token: (url) => tokens.token(url),
      forget: (url) => tokens.forget(url),
      logout: async (url) => {
        tokens.forget(url);
        return saved.remove(scopeOf(url));
      },
      signInLink: async (url) =>
        (await logins.status(url))
          ? logins.start(url, redirectUri())
          : undefined,
    },
    version,
  );
  const site = new PageStore(
    options.pagesDir ?? mcpPagesDir(),
    options.layout ?? DEFAULT_LAYOUT,
    (key) => reloadPage(server, key),
    () => session.sources(),
  );
  const reloadAll = () => {
    for (const key of site.list()) reloadPage(server, key);
  };
  const redirectUri = () => new URL(CALLBACK_PATH, server.url).href;
  const urlOf = (page: string) => new URL(`${page}/`, server.url).href;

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
      await checkPage(server, page);
      const issues = await server.check(page);
      send(res, 200, JSON.stringify({ url: urlOf(key), issues }), json);
    } catch (err) {
      log.error({ err }, "control route failed");
      send(res, 400, messageOf(err));
    }
  };

  const pageRoute = async (
    key: string,
    req: IncomingMessage,
    res: ServerResponse,
  ) => {
    if (req.method === "PUT") return setPage(key, req, res);
    if (req.method !== "DELETE") return send(res, 405, "PUT or DELETE");
    try {
      site.remove(key);
      server.forget(key);
      send(res, 200, `removed ${key}`);
    } catch (err) {
      log.error({ err }, "control route failed");
      send(res, 404, messageOf(err));
    }
  };

  const startLogin = async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const { url, returnTo }: { url: string; returnTo?: string } = JSON.parse(
        await readBody(req),
      );
      send(
        res,
        200,
        JSON.stringify({
          url: await logins.start(url, redirectUri(), returnTo),
        }),
        json,
      );
    } catch (err) {
      log.error({ err }, "control route failed");
      send(res, 502, messageOf(err));
    }
  };

  const dataRoute = dataRoutes(session, reloadAll, log);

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
    if (req.headers.authorization !== `Bearer ${token}`) {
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
      case "login": {
        await startLogin(req, res);
        break;
      }
      default: {
        if (route.startsWith("pages/"))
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
    origins: ["*"],
    viewKey,
    control,
    data: sessionData(session),
    signIn: (url) => logins.status(url),
    log,
    login: async (alias, key, returnTo) => {
      const url = site.page(key)?.rootProps().data[alias];
      if (!url) throw new Error(`no source ${alias} on page ${key}`);
      return logins.start(url, redirectUri(), returnTo);
    },
    logout: () => logins.logout(),
    callback: async (params) => {
      const error = params.get("error");
      if (error)
        throw new Error(
          [error, params.get("error_description")].filter(Boolean).join(": "),
        );
      return logins.complete(
        params.get("state") ?? "",
        params.get("code") ?? "",
      );
    },
  });
  writeFileSync(
    LOCK,
    JSON.stringify({
      pid: process.pid,
      port: server.port,
      url: server.url,
      token,
      viewKey,
      version,
      started: Date.now(),
      config: session.file,
      pagesDir: site.dir,
      layout: options.layout ?? DEFAULT_LAYOUT,
    }),
  );
  console.error(`n6k-serve page server ${server.url}`);
  log.info({ url: server.url, config: session.file, version }, "started");

  const stopped = Promise.withResolvers<void>();
  const shutdown = async () => {
    clearTimeout(timer);
    if (readLock()?.pid === process.pid) rmSync(LOCK, { force: true });
    site.close();
    await server.stop();
    log.info("stopped");
    stopped.resolve();
  };
  const idle = () => {
    clearTimeout(timer);
    if (exitWhenIdle && connections === 0)
      timer = setTimeout(() => void shutdown(), grace);
  };
  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());
  idle();
  return stopped.promise;
}
