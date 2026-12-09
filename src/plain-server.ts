import { createServer } from "node:http";
import { readClientEntries, serveClient } from "./client-route";
import { messageOf } from "./errors";
import type { PageEvents } from "./events-route";
import { applyCors, hostAllowed } from "./http-guard";
import {
  routeHandler,
  send,
  type Listening,
  type Serving,
  type Site,
} from "./server";
import type { ServerData } from "./server-data";
import { builtRender } from "./site-route";

function serveHost(hostname: string, port: number): string {
  if (hostname === "0.0.0.0" || hostname === "::") return `localhost:${port}`;
  return hostname.includes(":")
    ? `[${hostname}]:${port}`
    : `${hostname}:${port}`;
}

// Without --dev: plain node:http serving the built client.
export async function startPlainServer(
  site: Site,
  options: Serving,
  data: ServerData,
  events: PageEvents,
): Promise<Listening> {
  const render = builtRender(readClientEntries());
  const handle = routeHandler(site, options, data, events, render);
  const server = createServer((req, res) => {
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
    handle(req, res, notFound).catch((err: unknown) => {
      console.error(`${req.method} ${req.url}:`, err);
      if (res.headersSent) res.destroy();
      else send(res, 500, messageOf(err));
    });
  });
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
    load: render.load,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
