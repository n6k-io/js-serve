import type { ServerResponse } from "node:http";
import { REFUSED } from "../auth/auth";
import { cssReads, pageCss } from "../render/css";
import { messageOf } from "../errors";
import { PING_MS } from "../page-server/lock";
import { RELOAD_EVENT } from "../request";
import { send, type Refused, type Site } from "./server";

export class PageEvents {
  private readonly streams = new Map<string, Set<ServerResponse>>();

  constructor(private readonly site: Site) {}

  serve(res: ServerResponse, key: string, refused: Refused): void {
    const name = decodeURIComponent(key);
    if (refused(name)) return send(res, 403, REFUSED);
    if (!this.site.page(name)) return send(res, 404, `no page ${name}`);
    res.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-store",
    });
    res.flushHeaders();
    let open = this.streams.get(name);
    if (!open) this.streams.set(name, (open = new Set()));
    open.add(res);
    const ping = setInterval(() => res.write(": ping\n\n"), PING_MS);
    res.on("close", () => {
      clearInterval(ping);
      open.delete(res);
      if (open.size === 0) this.streams.delete(name);
    });
  }

  reload(key: string): void {
    for (const res of this.streams.get(key) ?? [])
      res.write(`event: ${RELOAD_EVENT}\ndata: \n\n`);
  }

  // Pages whose CSS scans file; their CSS is already invalidated.
  cssChanged(file: string): void {
    for (const key of this.streams.keys()) {
      const page = this.site.page(key);
      if (page && cssReads(page.file, page.layout, file)) this.reload(key);
    }
  }

  close(): void {
    for (const open of this.streams.values()) for (const res of open) res.end();
    this.streams.clear();
  }
}

export async function serveCss(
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
    send(res, 200, await pageCss(page.file, page.layout), {
      "Content-Type": "text/css; charset=utf-8",
      "Cache-Control": "no-store",
    });
  } catch (err) {
    send(res, 400, messageOf(err));
  }
}
