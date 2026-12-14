import os from "node:os";
import path from "node:path";
import { createServer, type Server as NetServer, type Socket } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { decode, encode } from "@msgpack/msgpack";
import { TEST_AUTH } from "../auth/kit";
import { DEFAULT_LAYOUT } from "../paths";
import {
  CLOSE_FRAME,
  FrameReader,
  N6K_FRAME,
  frame,
  type StreamFrame,
} from "../data/stream-frame";
import { startServer, type ServedPage, type Server, type Site } from "./server";

const HELLO = 11;
const HELLO_ERR = 13;

const page: ServedPage = {
  key: "p",
  title: "p",
  file: "/nonexistent/p.mdx",
  layout: DEFAULT_LAYOUT,
  layoutProps: { page: "p", source: "" },
  dataSources: () => ({ data: {}, tokens: {} }),
};
const site: Site = {
  resolve: () => {},
  page: (key) => (key === "p" ? page : undefined),
  list: () => ["p"],
};

let dir: string;
let upstream: NetServer;
let server: Server;
// What the fake compute socket received, per connection, and the connections themselves.
const received: StreamFrame[][] = [];
const conns: Socket[] = [];

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "n6k-compute-route-"));
  const socket = path.join(dir, "c.sock");
  upstream = createServer((conn) => {
    const frames: StreamFrame[] = [];
    received.push(frames);
    conns.push(conn);
    const reader = new FrameReader();
    conn.on("data", (chunk: Buffer) => {
      for (const f of reader.push(chunk)) {
        frames.push(f);
        if (conn.writable)
          conn.write(frame(f.type, Buffer.from(`echo:${f.payload}`)));
      }
    });
  });
  await new Promise<void>((r) => upstream.listen(socket, r));
  server = await startServer(site, {
    hostname: "127.0.0.1",
    port: 0,
    origins: [],
    auth: TEST_AUTH,
    ssr: false,
    compute: { socket: async () => socket, dispose: () => {} },
  });
});

afterAll(async () => {
  await server?.stop();
  upstream?.close();
  rmSync(dir, { recursive: true, force: true });
});

const wsUrl = (key: string) =>
  `${server.url.replace("http", "ws")}_n6k/compute/${key}/ws`;

function open(key: string, headers: Record<string, string> = {}) {
  const ws = new WebSocket(wsUrl(key), { headers } as never);
  ws.binaryType = "arraybuffer";
  const messages: (string | Uint8Array)[] = [];
  const closed = new Promise<{ code: number; reason: string }>((resolve) =>
    ws.addEventListener("close", (e) =>
      resolve({ code: e.code, reason: e.reason }),
    ),
  );
  ws.addEventListener("message", (e) =>
    messages.push(typeof e.data === "string" ? e.data : new Uint8Array(e.data)),
  );
  const opened = new Promise<void>((resolve, reject) => {
    ws.addEventListener("open", () => resolve());
    ws.addEventListener("error", () => reject(new Error("ws error")));
  });
  return { ws, messages, closed, opened };
}

async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}

const hello = (token?: string) =>
  encode({ t: HELLO, ...(token === undefined ? {} : { token }) });

const pageCookie = (port: number, key: string) =>
  `n6k_page_${port}_${Buffer.from(key).toString("base64url")}=${TEST_AUTH.pageToken(key)}`;

test("a page cookie is relayed to compute, binary as n6k and text as JSON-RPC", async () => {
  const before = received.length;
  const c = open("p", { cookie: pageCookie(server.port, "p") });
  await c.opened;
  c.ws.send(Uint8Array.of(1, 2));
  c.ws.send("{}");
  await until(() => c.messages.length === 2);
  expect(received[before]!.map((f) => f.type)).toEqual([N6K_FRAME, 1]);
  expect(c.messages[0]).toBeInstanceOf(Uint8Array);
  expect(Buffer.from(c.messages[0] as Uint8Array).toString()).toBe(
    "echo:\u0001\u0002",
  );
  expect(c.messages[1]).toBe("echo:{}");
  c.ws.close();
});

test("a HELLO with the page's token is relayed", async () => {
  const before = received.length;
  const token = TEST_AUTH.pageToken("p");
  const c = open("p");
  await c.opened;
  c.ws.send(hello(token));
  await until(() => c.messages.length === 1);
  expect(decode(received[before]![0]!.payload)).toMatchObject({
    t: HELLO,
    token,
  });
  c.ws.close();
});

test.each([
  ["another page's token", TEST_AUTH.pageToken("other")],
  ["a bad token", "nope"],
  ["no token", undefined],
])(
  "a HELLO with %s gets HELLO_ERR and never reaches compute",
  async (_, token) => {
    const before = received.length;
    const c = open("p");
    await c.opened;
    c.ws.send(hello(token));
    const { code } = await c.closed;
    expect(code).toBe(4403);
    expect(decode(c.messages[0] as Uint8Array)).toMatchObject({
      t: HELLO_ERR,
      exception_type: "PermissionException",
    });
    expect(received.length).toBe(before);
  },
);

test("an unknown page is refused at the upgrade", async () => {
  const c = open("nope", { cookie: pageCookie(server.port, "nope") });
  await expect(c.opened).rejects.toThrow();
});

test("compute's CLOSE frame closes the WebSocket with its code and reason", async () => {
  const before = conns.length;
  const c = open("p", { cookie: pageCookie(server.port, "p") });
  await c.opened;
  c.ws.send(Uint8Array.of(0));
  await until(() => conns.length > before);
  conns[before]!.end(frame(CLOSE_FRAME, encode({ code: 4001, reason: "bye" })));
  expect(await c.closed).toEqual({ code: 4001, reason: "bye" });
});
