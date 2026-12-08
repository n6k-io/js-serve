import type { ServerResponse } from "node:http";
import { REFUSED } from "./auth";
import { messageOf } from "./errors";
import { pageData } from "./page-data";
import { PAGE_PREFIX } from "./request";
import { send, type Refused, type Site } from "./server";

export { PAGE_PREFIX };

export async function servePageData(
  site: Site,
  res: ServerResponse,
  key: string,
  refused: Refused,
): Promise<void> {
  const name = decodeURIComponent(key);
  if (refused(name)) return send(res, 403, REFUSED);
  const page = site.page(name);
  if (!page) return send(res, 404, `no page ${name}`);
  try {
    const { json } = await pageData(page);
    send(res, 200, json, {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    });
  } catch (err) {
    send(res, 400, messageOf(err));
  }
}
