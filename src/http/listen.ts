import { createServer, type ServerResponse } from "node:http";
import type { Connect, ViteDevServer } from "vite";
import { readClientEntries, serveClient } from "./client-route";
import { messageOf } from "../errors";
import type { PageEvents } from "./events-route";
import { applyCors, hostAllowed } from "./guard";
import { computeUpgrade } from "./compute-route";
import {
  routeHandler,
  send,
  type Listening,
  type Serving,
  type Site,
} from "./server";
import type { ServerData } from "../data/server-data";
import { builtRender, type PageRender } from "./site-route";

function serveHost(hostname: string, port: number): string {
  if (hostname === "0.0.0.0" || hostname === "::") return `localhost:${port}`;
  return hostname.includes(":")
    ? `[${hostname}]:${port}`
    : `${hostname}:${port}`;
}

function failed(res: ServerResponse, err: unknown): void {
  console.error(err);
  if (res.headersSent) res.destroy();
  else send(res, 500, messageOf(err));
}

// The built client, or with --dev Vite's middleware after the routes.
export async function startHttpServer(
  site: Site,
  options: Serving,
  data: ServerData,
  events: PageEvents,
): Promise<Listening> {
  const server = createServer();
  let dev: { vite: ViteDevServer; render: PageRender } | undefined;
  if (options.dev) {
    const { viteDev } = await import("../render/vite-server");
    dev = await viteDev(server, site, events);
  }
  const render = dev?.render ?? builtRender(readClientEntries());
  const vite = dev?.vite;
  const handle = routeHandler(site, options, data, events, render);
  server.on("request", (req, res) => {
    const host = req.headers.host;
    if (!hostAllowed(host, options.hostname))
      return send(
        res,
        403,
        `Blocked request. This host (${JSON.stringify(host)}) is not allowed.`,
      );
    if (applyCors(req, res, options.origins)) return;
    const notFound = () => {
      const { pathname } = new URL(req.url ?? "/", "http://n6k");
      if (!serveClient(res, pathname)) send(res, 404, `not found: ${pathname}`);
    };
    const next: Connect.NextFunction = (err) =>
      err ? failed(res, err) : notFound();
    const fallback = vite ? () => vite.middlewares(req, res, next) : notFound;
    handle(req, res, fallback).catch((err: unknown) => failed(res, err));
  });
  if (options.compute) {
    const upgrade = computeUpgrade(
      site,
      options.auth,
      options.compute.socket,
      options.log,
    );
    server.on("upgrade", (req, socket, head) => {
      if (!hostAllowed(req.headers.host, options.hostname)) return;
      upgrade(req, socket, head);
    });
  }
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port, options.hostname, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("server: no TCP address after listen");
  const { port } = address;
  return {
    url: `http://${serveHost(options.hostname, port)}/`,
    port,
    vite,
    load: render.load,
    close: async () => {
      await vite?.close();
      await new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      });
    },
  };
}
