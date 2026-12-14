import os from "node:os";
import path from "node:path";
import { connect } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { decode, encode } from "@msgpack/msgpack";
import { loadNative, loadServer } from "../native";
import { lazyCompute, openCompute, type Compute } from "./compute";
import { TEST_AUTH } from "../auth/kit";
import { DEFAULT_LAYOUT } from "../paths";
import { startServer } from "../http/server";
import { openDuckDB } from "./duckdb";
import { FrameReader, N6K_FRAME, frame } from "./stream-frame";

const unixTest = test.skipIf(process.platform === "win32");

const HELLO = 11;
const HELLO_ACK = 12;

let dir: string;
let compute: Compute;

beforeAll(async () => {
  dir = mkdtempSync(path.join(os.tmpdir(), "n6k-compute-"));
  if (process.platform === "win32") return;
  const { extension } = await loadNative();
  compute = await openCompute(
    extension,
    await loadServer(),
    path.join(dir, "c.sock"),
  );
});

afterAll(() => {
  compute?.dispose();
  rmSync(dir, { recursive: true, force: true });
});

async function hello(socket: string): Promise<Record<string, unknown>> {
  const conn = connect(socket);
  const reader = new FrameReader();
  const reply = new Promise<Record<string, unknown>>((resolve, reject) => {
    conn.on("error", reject);
    conn.on("data", (chunk: Buffer) => {
      for (const f of reader.push(chunk))
        resolve(decode(f.payload) as Record<string, unknown>);
    });
  });
  conn.write(
    frame(N6K_FRAME, encode({ t: HELLO, token: "", protocol_version: 13 })),
  );
  try {
    return await reply;
  } finally {
    conn.destroy();
  }
}

unixTest("serves scratch on its socket", async () => {
  expect(await hello(compute.socket)).toMatchObject({ t: HELLO_ACK });
});

test("another DuckDB's queries run while compute serves", async () => {
  const { extension } = await loadNative();
  const created = await openDuckDB(extension, new Map());
  try {
    const reader = await created.conn.runAndReadAll("SELECT 42 AS n");
    expect(reader.getRowObjectsJS()).toEqual([{ n: 42 }]);
  } finally {
    created.dispose();
  }
});

unixTest(
  "the page server's compute answers a HELLO over its WebSocket, opened once",
  async () => {
    const lazy = lazyCompute(path.join(dir, "lazy.sock"));
    const page = {
      key: "p",
      title: "p",
      file: "/nonexistent/p.mdx",
      layout: DEFAULT_LAYOUT,
      layoutProps: { page: "p", source: "" },
      dataSources: () => ({ data: {}, tokens: {} }),
    };
    const server = await startServer(
      {
        resolve: () => {},
        page: (key) => (key === "p" ? page : undefined),
        list: () => ["p"],
      },
      {
        hostname: "127.0.0.1",
        port: 0,
        origins: [],
        auth: TEST_AUTH,
        ssr: false,
        compute: lazy,
      },
    );
    try {
      const ask = async () => {
        const ws = new WebSocket(
          `${server.url.replace("http", "ws")}_n6k/compute/p/ws`,
        );
        ws.binaryType = "arraybuffer";
        const reply = new Promise<Record<string, unknown>>((resolve) =>
          ws.addEventListener("message", (e) =>
            resolve(decode(new Uint8Array(e.data)) as Record<string, unknown>),
          ),
        );
        await new Promise((r) => ws.addEventListener("open", r));
        ws.send(
          encode({
            t: HELLO,
            token: TEST_AUTH.pageToken("p"),
            protocol_version: 13,
          }),
        );
        try {
          return await reply;
        } finally {
          ws.close();
        }
      };
      expect(await ask()).toMatchObject({ t: HELLO_ACK });
      expect(await ask()).toMatchObject({ t: HELLO_ACK });
      expect(await lazy.socket()).toBe(path.join(dir, "lazy.sock"));
    } finally {
      await server.stop();
    }
  },
);
