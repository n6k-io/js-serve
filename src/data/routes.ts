import type { IncomingMessage, ServerResponse } from "node:http";
import type { DataSession } from "./session";
import type { Logger } from "../log";
import { readBody } from "../http/server";
import { send } from "../http/server";
import { messageOf } from "../errors";

type ServerBody = { name: string; url: string };
type AttachBody = { server: string; catalog: string; alias?: string };
type SqlBody = { sql: string; timeout_seconds?: number };
type NamedBody = { name: string; arguments?: Record<string, unknown> };
type ResourceBody = { uri: string };

const JSON_TYPE = { "Content-Type": "application/json" };

const ms = (seconds: number | undefined) =>
  seconds === undefined ? undefined : seconds * 1000;

const body = async <T>(req: IncomingMessage): Promise<T> => {
  const parsed: T = JSON.parse(await readBody(req));
  return parsed;
};

const strings = (args: Record<string, unknown> | undefined) =>
  args &&
  Object.fromEntries(Object.entries(args).map(([k, v]) => [k, String(v)]));

// The page server's /_n6k/control/data/* routes, which the MCP data tools call.
export function dataRoutes(
  session: DataSession,
  changed: () => void,
  log: Logger,
) {
  const text = async (
    route: string,
    req: IncomingMessage,
    url: URL,
  ): Promise<string | undefined> => {
    const method = req.method;
    if (route === "servers" && method === "GET") return session.listServers();
    if (route === "servers" && method === "POST") {
      const { name, url: wsUrl } = await body<ServerBody>(req);
      return session.addServer(name, wsUrl);
    }
    if (route.startsWith("servers/") && method === "DELETE") {
      const reply = await session.removeServer(
        decodeURIComponent(route.slice(8)),
      );
      changed();
      return reply;
    }
    if (route === "catalogs" && method === "GET")
      return session.listCatalogs(url.searchParams.get("server") ?? undefined);
    if (route === "attach" && method === "POST") {
      const { server, catalog, alias } = await body<AttachBody>(req);
      const reply = await session.attach(server, catalog, alias);
      changed();
      return reply;
    }
    if (route === "query" && method === "POST") {
      const { sql, timeout_seconds } = await body<SqlBody>(req);
      return session.query(sql, ms(timeout_seconds));
    }
    if (route === "execute" && method === "POST") {
      const { sql, timeout_seconds } = await body<SqlBody>(req);
      return session.execute(sql, ms(timeout_seconds));
    }
    return undefined;
  };

  const json = async (
    route: string,
    req: IncomingMessage,
  ): Promise<unknown> => {
    if (route === "remote" && req.method === "GET")
      return session.remoteListing();
    if (req.method !== "POST") return undefined;
    if (route === "remote/tool") {
      const { name, arguments: args } = await body<NamedBody>(req);
      const remote = await session.remoteFor(name);
      return remote.callTool(name, args);
    }
    if (route === "remote/prompt") {
      const { name, arguments: args } = await body<NamedBody>(req);
      const remote = await session.remoteFor(name);
      return remote.getPrompt(name, strings(args));
    }
    if (route === "remote/resource") {
      const { uri } = await body<ResourceBody>(req);
      const remote = await session.remoteFor(uri);
      return remote.readResource(uri);
    }
    return undefined;
  };

  return async (
    route: string,
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ): Promise<void> => {
    try {
      if (route.startsWith("remote")) {
        const reply = await json(route, req);
        if (reply === undefined)
          return send(res, 404, `no data route ${req.method} ${route}`);
        return send(res, 200, JSON.stringify(reply), JSON_TYPE);
      }
      const reply = await text(route, req, url);
      if (reply === undefined)
        return send(res, 404, `no data route ${req.method} ${route}`);
      send(res, 200, reply);
    } catch (err) {
      log.error({ err, route, method: req.method }, "data route failed");
      send(res, 400, messageOf(err));
    }
  };
}
