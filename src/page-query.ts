import type { DuckDBConnection } from "@duckdb/node-api";
import type { ConnectionLike } from "@n6k.io/db";
import { brief, type Logger } from "./log";

export const PAGE_QUERY_TIMEOUT_MS = 120_000;

let nextQuery = 0;
const tails = new WeakMap<DuckDBConnection, Promise<unknown>>();

// Queries on conn run one at a time, so the clock starts when a query does and interrupt() stops that one.
export function timed(
  conn: DuckDBConnection,
  shaped: ConnectionLike,
  page: string,
  log: Logger | undefined,
  limitMs = PAGE_QUERY_TIMEOUT_MS,
): ConnectionLike {
  const run = async (sql: string) => {
    const id = ++nextQuery;
    const start = performance.now();
    const ms = () => Math.round(performance.now() - start);
    log?.info({ query: id, page, sql: brief(sql) }, "query started");
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      log?.warn({ query: id, page, ms: ms() }, "query timed out; interrupting");
      conn.interrupt();
    }, limitMs);
    try {
      const result = await shaped.query(sql);
      log?.info({ query: id, page, ms: ms() }, "query finished");
      return result;
    } catch (err) {
      log?.warn({ query: id, page, ms: ms(), err }, "query failed");
      if (timedOut)
        throw new Error(
          `the query timed out after ${limitMs / 1000}s and was cancelled`,
          { cause: err },
        );
      throw err;
    } finally {
      clearTimeout(timer);
    }
  };
  return {
    ...shaped,
    query: (sql) => {
      const result = (tails.get(conn) ?? Promise.resolve()).then(() =>
        run(sql),
      );
      tails.set(
        conn,
        result.catch(() => {}),
      );
      return result;
    },
  };
}
