import { rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { PageStore, type Attach } from "./page-store";
import { OidcLogins } from "./oidc";
import { CONTROL_PREFIX, LOCK, readLock } from "./page-lock";
import { readBody } from "./query-route";
import {
  checkPage,
  reloadPage,
  send,
  startServer,
  type ServeOptions,
} from "./server";

type SetBody = { mdx: string; attach?: Attach };

const json = { "Content-Type": "application/json" };

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// The one HTTP server shared by every `n6k-serve mcp` process; they find it through LOCK.
// Resolves once it has shut down: no connections left for the grace period, or a signal.
export async function runPageServer(
  options: ServeOptions,
  version: string,
  oidcLogin: boolean,
): Promise<void> {
  const token = Buffer.from(
    crypto.getRandomValues(new Uint8Array(32)),
  ).toString("base64url");
  const grace = Number(process.env.N6K_UI_GRACE_MS ?? 30_000);
  let connections = 0;
  let timer: Timer | undefined;
  const site = new PageStore((key) => reloadPage(server, key), oidcLogin);
  const logins = oidcLogin ? new OidcLogins() : undefined;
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
      const { mdx, attach }: SetBody = JSON.parse(await readBody(req));
      await checkPage(server, await site.set(key, mdx, attach));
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
      send(res, 200, `removed ${key}`);
    } catch (err) {
      send(res, 404, messageOf(err));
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
      default: {
        if (route.startsWith("pages/"))
          await pageRoute(decodeURIComponent(route.slice(6)), req, res);
        else send(res, 404, `no control route ${route}`);
      }
    }
    return true;
  };

  const server = await startServer(site, {
    ...options,
    origins: ["*"],
    control,
    token: (_alias, url) =>
      logins && url
        ? logins.sessionFor(url).then((session) => session.token())
        : undefined,
  });
  writeFileSync(
    LOCK,
    JSON.stringify({
      pid: process.pid,
      port: server.port,
      url: server.url,
      token,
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
