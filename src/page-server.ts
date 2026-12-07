import { rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { DataSession, sessionData } from "./data-session";
import { mcpConfigFile } from "./paths";
import { PageStore } from "./page-store";
import { loadNative, type Native } from "./ssr-data";
import { OidcLogins } from "./oidc";
import { SavedLogins } from "./saved-logins";
import { CONTROL_PREFIX, LOCK, readLock } from "./page-lock";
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
type ServerBody = { name: string; url: string };
type AttachBody = { server: string; catalog: string; alias?: string };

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
// Resolves once it has shut down: no connections left for the grace period, or a signal.
export async function runPageServer(
  options: ServeOptions,
  version: string,
): Promise<void> {
  const token = random();
  const viewKey = random();
  const grace = Number(process.env.N6K_UI_GRACE_MS ?? 30_000);
  let connections = 0;
  let timer: Timer | undefined;
  const saved = new SavedLogins();
  const logins = new OidcLogins(saved);
  let native: Promise<Native | string> | undefined;
  const session = new DataSession(
    options.config ?? mcpConfigFile(),
    () =>
      (native ??= loadNative().catch(
        (err: unknown) => `native DuckDB unavailable: ${messageOf(err)}`,
      )),
    {
      stamp: () => saved.stamp(),
      signInLink: async (url) =>
        (await logins.status(url))
          ? logins.start(url, redirectUri())
          : undefined,
    },
  );
  const site = new PageStore(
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
    req.on("close", () => {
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
      await checkPage(server, await site.set(key, mdx));
      send(res, 200, JSON.stringify({ url: urlOf(key) }), json);
    } catch (err) {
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
      send(res, 502, messageOf(err));
    }
  };

  const dataRoute = async (
    route: string,
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ) => {
    try {
      let reply: string;
      if (route === "servers" && req.method === "GET")
        reply = await session.listServers();
      else if (route === "servers" && req.method === "POST") {
        const { name, url: wsUrl }: ServerBody = JSON.parse(
          await readBody(req),
        );
        reply = await session.addServer(name, wsUrl);
      } else if (route.startsWith("servers/") && req.method === "DELETE") {
        reply = await session.removeServer(decodeURIComponent(route.slice(8)));
        reloadAll();
      } else if (route === "catalogs" && req.method === "GET")
        reply = await session.listCatalogs(
          url.searchParams.get("server") ?? undefined,
        );
      else if (route === "attach" && req.method === "POST") {
        const {
          server: name,
          catalog,
          alias,
        }: AttachBody = JSON.parse(await readBody(req));
        reply = await session.attach(name, catalog, alias);
        reloadAll();
      } else return send(res, 404, `no data route ${req.method} ${route}`);
      send(res, 200, reply);
    } catch (err) {
      send(res, 400, messageOf(err));
    }
  };

  const pages = () =>
    JSON.stringify(site.list().map((page) => ({ page, url: urlOf(page) })));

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
    switch (route) {
      case "health": {
        send(res, 200, version);
        break;
      }
      case "connect": {
        hold(req, res);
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
    }),
  );
  console.error(`n6k-serve page server ${server.url}`);

  const stopped = Promise.withResolvers<void>();
  const shutdown = async () => {
    clearTimeout(timer);
    if (readLock()?.pid === process.pid) rmSync(LOCK, { force: true });
    await server.stop();
    stopped.resolve();
  };
  const idle = () => {
    clearTimeout(timer);
    if (connections === 0) timer = setTimeout(() => void shutdown(), grace);
  };
  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());
  idle();
  return stopped.promise;
}
