import type { IncomingMessage, ServerResponse } from "node:http";
import { REFUSED } from "../auth/auth";
import type { Logger } from "../log";
import { send } from "./server";

export const MAX_PANEL_LOG_BYTES = 16 * 1024;

async function readCapped(req: IncomingMessage): Promise<string | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_PANEL_LOG_BYTES) return undefined;
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function servePanelLog(
  log: Logger | undefined,
  req: IncomingMessage,
  res: ServerResponse,
  refused: () => boolean,
): Promise<void> {
  if (refused()) return send(res, 403, REFUSED);
  if (req.method !== "POST") return send(res, 405, "POST a JSON body");
  const body = await readCapped(req);
  if (body === undefined)
    return send(res, 413, `over ${MAX_PANEL_LOG_BYTES} bytes`);
  let panel: unknown;
  try {
    panel = JSON.parse(body);
  } catch {
    return send(res, 400, "not JSON");
  }
  if (typeof panel === "object" && panel !== null && "error" in panel)
    log?.error({ panel }, "panel error");
  else log?.info({ panel }, "panel");
  send(res, 200, "logged");
}
