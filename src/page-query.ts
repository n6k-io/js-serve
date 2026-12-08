import type { DuckDBConnection } from "@duckdb/node-api";
import type { ConnectionLike } from "@n6k.io/db";
import { brief, type Logger } from "./log";

export const PAGE_QUERY_TIMEOUT_MS = 120_000;
export const POOL_SIZE = 4;

type Waiter = {
  resolve: (conn: DuckDBConnection) => void;
  reject: (err: Error) => void;
};

// Up to size connections, opened as needed; a caller past that waits for one to come back.
export class ConnectionPool {
  private readonly idle: DuckDBConnection[] = [];
  private readonly waiting: Waiter[] = [];
  private opened = 0;
  private closed = false;

  constructor(
    private readonly open: () => Promise<DuckDBConnection>,
    private readonly size = POOL_SIZE,
  ) {}

  async use<T>(work: (conn: DuckDBConnection) => Promise<T>): Promise<T> {
    const conn = await this.acquire();
    try {
      return await work(conn);
    } finally {
      this.release(conn);
    }
  }

  private async acquire(): Promise<DuckDBConnection> {
    if (this.closed) throw new Error("connection pool closed");
    const idle = this.idle.pop();
    if (idle) return idle;
    if (this.opened < this.size) {
      this.opened++;
      try {
        return await this.open();
      } catch (err) {
        this.opened--;
        throw err;
      }
    }
    return new Promise((resolve, reject) =>
      this.waiting.push({ resolve, reject }),
    );
  }

  private release(conn: DuckDBConnection): void {
    if (this.closed) {
      conn.disconnectSync();
      return;
    }
    const next = this.waiting.shift();
    if (next) next.resolve(conn);
    else this.idle.push(conn);
  }

  close(): void {
    this.closed = true;
    for (const conn of this.idle.splice(0)) conn.disconnectSync();
    for (const { reject } of this.waiting.splice(0))
      reject(new Error("connection pool closed"));
  }
}

let nextQuery = 0;

// Each query runs on a pooled connection of its own, so the timeout's interrupt() stops only that query.
export function timed(
  pool: ConnectionPool,
  shape: (conn: DuckDBConnection) => ConnectionLike,
  page: string,
  log: Logger | undefined,
  limitMs = PAGE_QUERY_TIMEOUT_MS,
): ConnectionLike {
  const run = async (conn: DuckDBConnection, sql: string) => {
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
      const result = await shape(conn).query(sql);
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
    query: (sql) => pool.use((conn) => run(conn, sql)),
    close: async () => {},
  };
}
