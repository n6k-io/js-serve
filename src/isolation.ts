import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { VIEW_KEY_HEADER } from "./query-wire";

export const REFUSED = "refused: cross-site request";

function same(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

// Fetch Metadata resource isolation (https://web.dev/articles/fetch-metadata):
// another site's page cannot read these routes, while navigations and clients
// that are not browsers can. The MCP panel runs on its host's origin and
// proves itself with the view key from its tool result.
export function crossSite(req: IncomingMessage, viewKey?: string): boolean {
  const key = req.headers[VIEW_KEY_HEADER];
  if (viewKey !== undefined && typeof key === "string" && same(key, viewKey))
    return false;
  const site = req.headers["sec-fetch-site"];
  if (site === undefined || ["same-origin", "none"].includes(site))
    return false;
  return !(
    req.headers["sec-fetch-mode"] === "navigate" && req.method === "GET"
  );
}
