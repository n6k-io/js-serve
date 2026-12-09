import { expect, test } from "bun:test";
import type { DuckDBConnection } from "@duckdb/node-api";
import type { ConnectionLike } from "@n6k.io/db";
import { ConnectionPool, timed } from "./page-query";
import { QUIET } from "../test-kit";

const shape = (conn: DuckDBConnection) => conn as unknown as ConnectionLike;

// "hang" runs until interrupted or released.
function fake(size = 2) {
  const started: string[] = [];
  const hangStarted = Promise.withResolvers<void>();
  let release: (() => void) | undefined;
  let opened = 0;
  let interrupts = 0;
  const pool = new ConnectionPool(async () => {
    opened++;
    let reject: ((err: Error) => void) | undefined;
    return {
      interrupt: () => {
        interrupts++;
        reject?.(new Error("INTERRUPT Error: Interrupted!"));
      },
      disconnectSync: () => {},
      query: (sql: string) => {
        started.push(sql);
        const result = { schema: { fields: [] }, toArray: () => [] };
        if (sql !== "hang") return Promise.resolve(result);
        const run = Promise.withResolvers<typeof result>();
        reject = run.reject;
        release = () => run.resolve(result);
        hangStarted.resolve();
        return run.promise;
      },
    } as unknown as DuckDBConnection;
  }, size);
  return {
    pool,
    started,
    hangStarted: hangStarted.promise,
    release: () => release?.(),
    opened: () => opened,
    interrupts: () => interrupts,
  };
}

test("a query that hangs is interrupted after the limit", async () => {
  const { pool, interrupts } = fake();
  const q = timed(pool, shape, "p", QUIET, 50);
  await expect(q.query("hang")).rejects.toThrow();
  expect(interrupts()).toBe(1);
});

test("a hung query does not hold up another page's", async () => {
  const { pool, started, release } = fake();
  const hung = timed(pool, shape, "a", QUIET).query("hang");
  await timed(pool, shape, "b", QUIET).query("select 1");
  expect(started).toEqual(["hang", "select 1"]);
  release();
  await hung;
});

test("past the pool size a query waits for a connection to come back", async () => {
  const { pool, started, hangStarted, release, opened } = fake(1);
  const hung = timed(pool, shape, "a", QUIET).query("hang");
  const next = timed(pool, shape, "b", QUIET).query("select 1");
  await hangStarted;
  expect(started).toEqual(["hang"]);
  release();
  await Promise.all([hung, next]);
  expect(started).toEqual(["hang", "select 1"]);
  expect(opened()).toBe(1);
});
