import { expect, test } from "bun:test";
import type { DuckDBConnection } from "@duckdb/node-api";
import type { ConnectionLike } from "@n6k.io/db";
import pino from "pino";
import { timed } from "./page-query";

type Line = { msg: string; query?: number; err?: unknown };

function fake() {
  const lines: Line[] = [];
  const log = pino(
    { level: "info" },
    { write: (s: string) => void lines.push(JSON.parse(s) as Line) },
  );
  let reject: ((err: Error) => void) | undefined;
  const started: string[] = [];
  const conn = {
    interrupt: () => reject?.(new Error("INTERRUPT Error: Interrupted!")),
  } as unknown as DuckDBConnection;
  const shaped: ConnectionLike = {
    query: (sql: string) => {
      started.push(sql);
      if (sql === "hang")
        return new Promise((_, r) => (reject = r)) as ReturnType<
          ConnectionLike["query"]
        >;
      return Promise.resolve({
        schema: { fields: [] },
        toArray: () => [],
      });
    },
    close: async () => {},
  };
  return { lines, log, conn, shaped, started };
}

test("a query that hangs is interrupted after the limit; the next one then runs", async () => {
  const { lines, log, conn, shaped, started } = fake();
  const q = timed(conn, shaped, "p", log, 50);
  const hung = q.query("hang");
  const next = q.query("select 1");
  await Promise.resolve();
  expect(started).toEqual(["hang"]);
  await expect(hung).rejects.toThrow(
    "the query timed out after 0.05s and was cancelled",
  );
  await next;
  expect(started).toEqual(["hang", "select 1"]);
  expect(lines.map((l) => l.msg)).toEqual([
    "query started",
    "query timed out; interrupting",
    "query failed",
    "query started",
    "query finished",
  ]);
});

test("connections made for one conn share its queue", async () => {
  const { log, conn, shaped, started } = fake();
  const a = timed(conn, shaped, "a", log, 50);
  const b = timed(conn, shaped, "b", log, 50);
  const hung = a.query("hang").catch(() => {});
  const next = b.query("select 1");
  await Promise.resolve();
  expect(started).toEqual(["hang"]);
  await Promise.all([hung, next]);
  expect(started).toEqual(["hang", "select 1"]);
});
