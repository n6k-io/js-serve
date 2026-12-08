import { expect, test } from "bun:test";
import type { DuckDBConnection } from "@duckdb/node-api";
import type { ConnectionLike } from "@n6k.io/db";
import pino from "pino";
import { ConnectionPool, timed } from "./page-query";

type Line = { msg: string; query?: number; err?: unknown };

const shape = (conn: DuckDBConnection) => conn as unknown as ConnectionLike;

// Each fake connection fails a running "hang" when interrupted.
function fake(size = 2) {
  const lines: Line[] = [];
  const log = pino(
    { level: "info" },
    { write: (s: string) => void lines.push(JSON.parse(s) as Line) },
  );
  const started: string[] = [];
  let opened = 0;
  const pool = new ConnectionPool(async () => {
    opened++;
    let reject: ((err: Error) => void) | undefined;
    return {
      interrupt: () => reject?.(new Error("INTERRUPT Error: Interrupted!")),
      disconnectSync: () => {},
      query: (sql: string) => {
        started.push(sql);
        if (sql === "hang") return new Promise((_, r) => (reject = r));
        return Promise.resolve({ schema: { fields: [] }, toArray: () => [] });
      },
    } as unknown as DuckDBConnection;
  }, size);
  return { lines, log, pool, started, opened: () => opened };
}

test("a query that hangs is interrupted after the limit", async () => {
  const { lines, log, pool } = fake();
  const q = timed(pool, shape, "p", log, 50);
  await expect(q.query("hang")).rejects.toThrow(
    "the query timed out after 0.05s and was cancelled",
  );
  expect(lines.map((l) => l.msg)).toEqual([
    "query started",
    "query timed out; interrupting",
    "query failed",
  ]);
});

test("a hung query does not hold up another page's", async () => {
  const { log, pool, started } = fake();
  const hung = timed(pool, shape, "a", log, 1000).query("hang");
  await timed(pool, shape, "b", log, 1000).query("select 1");
  expect(started).toEqual(["hang", "select 1"]);
  await hung.catch(() => {});
});

test("past the pool size a query waits for a connection to come back", async () => {
  const { log, pool, started, opened } = fake(1);
  const hung = timed(pool, shape, "a", log, 50).query("hang");
  const next = timed(pool, shape, "b", log, 50).query("select 1");
  await Bun.sleep(10);
  expect(started).toEqual(["hang"]);
  await hung.catch(() => {});
  await next;
  expect(started).toEqual(["hang", "select 1"]);
  expect(opened()).toBe(1);
});
