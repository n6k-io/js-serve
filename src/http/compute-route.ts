import type { IncomingMessage } from "node:http";
import { connect } from "node:net";
import type { Duplex } from "node:stream";
import { decodeMulti, encode } from "@msgpack/msgpack";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import { REFUSED, type Auth } from "../auth/auth";
import { messageOf } from "../errors";
import type { Logger } from "../log";
import { COMPUTE_PREFIX } from "../request";
import {
  CLOSE_FRAME,
  FrameReader,
  JSONRPC_FRAME,
  N6K_FRAME,
  frame,
} from "../data/stream-frame";
import type { Site } from "./server";

const HELLO_ERR = 13;
const REFUSED_CLOSE = 4403;
const UNAVAILABLE_CLOSE = 1011;

function pageOf(pathname: string): string | undefined {
  if (!pathname.startsWith(COMPUTE_PREFIX) || !pathname.endsWith("/ws"))
    return undefined;
  try {
    return decodeURIComponent(pathname.slice(COMPUTE_PREFIX.length, -3));
  } catch {
    return undefined;
  }
}

function bytes(data: RawData): Buffer {
  if (Array.isArray(data)) return Buffer.concat(data);
  return data instanceof ArrayBuffer ? Buffer.from(data) : data;
}

// A field of the msgpack map that starts the n6k frame.
function headerField(payload: Uint8Array, key: string): unknown {
  try {
    const header: unknown = decodeMulti(payload).next().value;
    if (typeof header !== "object" || header === null) return undefined;
    return Object.entries(header).find(([k]) => k === key)?.[1];
  } catch {
    return undefined;
  }
}

function tokenOf(data: RawData): string | undefined {
  const token = headerField(bytes(data), "token");
  return typeof token === "string" ? token : undefined;
}

function refuse(socket: Duplex, status: number, text: string): void {
  socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\n\r\n`);
}

// Relays one WebSocket to the compute socket: binary messages are n6k frames, text JSON-RPC.
type Held = { data: RawData; isBinary: boolean };

function relay(ws: WebSocket, path: string, held: Held[], log?: Logger) {
  const upstream = connect(path);
  const reader = new FrameReader();
  const send = (data: RawData, isBinary: boolean) =>
    upstream.write(frame(isBinary ? N6K_FRAME : JSONRPC_FRAME, bytes(data)));
  for (const { data, isBinary } of held) send(data, isBinary);
  ws.on("message", send);
  ws.on("close", () => upstream.destroy());
  upstream.on("data", (chunk: Buffer) => {
    for (const f of reader.push(chunk))
      switch (f.type) {
        case N6K_FRAME: {
          ws.send(f.payload, { binary: true });
          break;
        }
        case JSONRPC_FRAME: {
          ws.send(f.payload.toString("utf8"), { binary: false });
          break;
        }
        case CLOSE_FRAME: {
          const code = headerField(f.payload, "code");
          const reason = headerField(f.payload, "reason");
          ws.close(
            typeof code === "number" ? code : 1000,
            typeof reason === "string" ? reason : "",
          );
        }
      }
  });
  upstream.on("error", (err) => {
    log?.warn({ err }, "compute socket failed");
    ws.close(UNAVAILABLE_CLOSE, "compute unavailable");
  });
  upstream.on("close", () => {
    if (ws.readyState === ws.OPEN)
      ws.close(UNAVAILABLE_CLOSE, "compute closed");
  });
}

// Upgrades COMPUTE_PREFIX<page>/ws. A request the page's cookie (or token) allows is relayed at once; otherwise its
// first frame, the n6k HELLO, must carry a token allowed for the page, since n6k_server does not check it.
export function computeUpgrade(
  site: Site,
  auth: Auth,
  socketPath: () => Promise<string>,
  log?: Logger,
): (req: IncomingMessage, socket: Duplex, head: Buffer) => boolean {
  const wss = new WebSocketServer({ noServer: true });
  return (req, socket, head) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "n6k"}`);
    const page = pageOf(url.pathname);
    if (page === undefined) return false;
    if (!site.page(page)) {
      refuse(socket, 404, "Not Found");
      return true;
    }
    const allowed = auth.allows(req, url, req.socket.localPort ?? 0, page);
    wss.handleUpgrade(req, socket, head, (ws) => {
      const held: Held[] = [];
      const hold = (data: RawData, isBinary: boolean) =>
        held.push({ data, isBinary });
      ws.on("message", hold);
      const start = () => {
        socketPath().then(
          (path) => {
            ws.off("message", hold);
            if (ws.readyState === ws.OPEN) relay(ws, path, held, log);
          },
          (err: unknown) => {
            log?.error({ err }, "compute DuckDB unavailable");
            ws.close(UNAVAILABLE_CLOSE, messageOf(err).slice(0, 120));
          },
        );
      };
      if (allowed) return start();
      ws.once("message", (data) => {
        const token = tokenOf(data);
        if (token !== undefined && auth.allowsToken(token, page))
          return start();
        ws.off("message", hold);
        ws.send(
          encode({
            t: HELLO_ERR,
            exception_type: "PermissionException",
            exception_message: REFUSED,
          }),
        );
        ws.close(REFUSED_CLOSE, REFUSED);
      });
    });
    return true;
  };
}
