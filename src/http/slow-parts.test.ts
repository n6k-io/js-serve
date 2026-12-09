import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ConnectionLike } from "@n6k.io/db";
import { TEST_AUTH } from "../auth/kit";
import { DEFAULT_LAYOUT } from "../paths";
import { startServer, type ServedPage, type Server } from "./server";
import type { ServerData } from "../data/server-data";

const SLOW = "SELECT 42 AS n FROM db.slow";
const TYPO = "SELECT flg FROM db.t";

let dir: string;
let server: Server;
let page: ServedPage;
const slow = Promise.withResolvers<void>();

const result = (rows: Record<string, unknown>[]) => ({
  schema: {
    fields: Object.keys(rows[0] ?? {}).map((name) => ({
      name,
      type: { typeId: 2 },
    })),
  },
  toArray: () => rows.map((r) => ({ toJSON: () => r })),
});

const conn: ConnectionLike = {
  query: async (sql) => {
    if (sql.includes("flg")) throw new Error("column flg not found");
    if (sql.includes("db.slow")) await slow.promise;
    return result([{ n: 42 }]);
  },
  close: async () => {},
};

const data: ServerData = {
  engineFor: async () => ({
    engine: { connect: async () => conn, metadataFns: {} },
    failures: {},
  }),
  stop: () => {},
};

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "n6k-slow-parts-"));
  const file = path.join(dir, "p.mdx");
  writeFileSync(
    file,
    [
      `<Metric label="Rows" query="SELECT 1 AS n" value="sum(n)" />`,
      `<Metric label="Slow" query="${SLOW}" value="sum(n)" />`,
      `<Table query="${TYPO}" />`,
    ].join("\n\n"),
  );
  page = {
    title: "p",
    key: "p",
    file,
    layout: DEFAULT_LAYOUT,
    layoutProps: { page: "p", source: "/_n6k/source/" },
    dataSources: () => ({ data: { db: "ws://127.0.0.1:9/ws" }, tokens: {} }),
  };
  server = await startServer(
    {
      resolve: () => ({ kind: "page", page, rest: "/" }),
      page: (key) => (key === "p" ? page : undefined),
      list: () => ["p"],
    },
    { hostname: "127.0.0.1", port: 0, origins: [], auth: TEST_AUTH, data },
  );
}, 60_000);

afterAll(async () => {
  slow.resolve();
  await server?.stop();
  rmSync(dir, { recursive: true, force: true });
});

test("a part still waiting on its data is reported pending until it arrives", async () => {
  const waiting = await server.check(page, 300);
  expect(waiting.hasData).toBe(true);
  expect(waiting.pending).toEqual(["Metric"]);
  expect(waiting.queryErrors.map((e) => e.sql)).toEqual([TYPO]);

  slow.resolve();
  const settled = await server.check(page, 10_000);
  expect(settled.pending).toEqual([]);
  expect(settled.errors).toEqual([]);
  expect(settled.queryErrors.map((e) => e.sql)).toEqual([TYPO]);
}, 60_000);
