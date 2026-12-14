import type { ServerResponse } from "node:http";
import { REFUSED } from "../auth/auth";
import { ApiKeyLogin } from "../auth/login-tokens";
import { send, type Refused, type Site } from "./server";

export type AccessToken = (wsUrl: string) => Promise<string | undefined>;

// `<page>/<alias>`: a short-lived access token for the server the page reads that alias from.
export async function serveAccessToken(
  site: Site,
  accessToken: AccessToken | undefined,
  res: ServerResponse,
  rest: string,
  refused: Refused,
): Promise<void> {
  const at = rest.lastIndexOf("/");
  const name = decodeURIComponent(rest.slice(0, Math.max(0, at)));
  const alias = decodeURIComponent(rest.slice(at + 1));
  if (refused(name)) return send(res, 403, REFUSED);
  if (!accessToken) return send(res, 404, "no access tokens on this server");
  const page = site.page(name);
  if (!page) return send(res, 404, `no page ${name}`);
  const url = Object.hasOwn(page.dataSources().data, alias)
    ? page.dataSources().data[alias]
    : undefined;
  if (url === undefined)
    return send(res, 404, `page ${name} reads no alias ${alias}`);
  let token: string | undefined;
  try {
    token = await accessToken(url);
  } catch (err) {
    if (err instanceof ApiKeyLogin) return send(res, 403, err.message);
    throw err;
  }
  if (token === undefined) return send(res, 404, `no login for ${alias}`);
  send(res, 200, token, { "Cache-Control": "no-store" });
}
