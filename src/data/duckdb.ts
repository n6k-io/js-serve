import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import type { DuckDBConnection, DuckDBInstance } from "@duckdb/node-api";
import { ConnectionPool } from "./page-query";
import { EXTENSION_DIR } from "../paths";
import type { TextTransport } from "../mcp/remote";
import { DATA_TIMEOUT_MS } from "./server-data";

export type Created = {
  // A query or execute from the agent gets a connection of its own from here.
  connect: () => Promise<DuckDBConnection>;
  // Page queries, run side by side.
  pool: ConnectionPool;
  conn: DuckDBConnection;
  // n6k_send_text runs here, so a send never waits behind a query on conn.
  sender: DuckDBConnection;
  dispose: () => void;
};
export type Row = Record<string, unknown>;

export class DataError extends Error {}

// For connecting, attaching and listing on a server.
export const CONNECT_TIMEOUT_MS = 30_000;

// Runs work on conn; past ms, interrupts it and fails with a message naming what.
export async function bounded<T>(
  conn: DuckDBConnection,
  ms: number,
  what: string,
  work: () => Promise<T>,
): Promise<T> {
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    conn.interrupt();
  }, ms);
  try {
    return await work();
  } catch (err) {
    if (timedOut)
      throw new DataError(
        `${what} timed out after ${ms / 1000}s and was cancelled`,
      );
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// The default database, in memory under this name so that `memory`, the usual n6kd catalog, is free as an alias.
export const SCRATCH = "scratch";
export const RESERVED = new Set([SCRATCH, "system", "temp"]);

export const ON_TEXT = "n6k_serve_on_text";
export const ON_CLOSE = "n6k_serve_on_close";

export type Texts = Map<string, TextTransport>;

// Every DuckDB n6k-serve opens: in memory, extensions from EXTENSION_DIR.
export async function openInstance(
  config: Record<string, string> = {},
): Promise<DuckDBInstance> {
  const { DuckDBInstance } = await import("@duckdb/node-api");
  return DuckDBInstance.create(":memory:", {
    allow_unsigned_extensions: "true",
    extension_directory: EXTENSION_DIR,
    ...config,
  });
}

export async function openDuckDB(
  extension: string,
  texts: Texts,
): Promise<Created> {
  const { DuckDBScalarFunction, UUID, VARCHAR } =
    await import("@duckdb/node-api");
  // Empty: logins arrive as in-memory access tokens, so nothing here reads or writes the store.
  const secrets = mkdtempSync(path.join(os.tmpdir(), "n6k-serve-secrets-"));
  const instance = await openInstance({ secret_directory: secrets });
  const conn = await instance.connect();
  const sender = await instance.connect();
  const pool = new ConnectionPool(() => instance.connect());
  const dispose = () => {
    pool.close();
    sender.disconnectSync();
    conn.disconnectSync();
    instance.closeSync();
    rmSync(secrets, { recursive: true, force: true });
  };
  try {
    await setUp(conn, [extension]);
    for (const [name, onText] of [
      [ON_TEXT, true],
      [ON_CLOSE, false],
    ] as const)
      conn.registerScalarFunction(
        DuckDBScalarFunction.create({
          name,
          returnType: VARCHAR,
          parameterTypes: [UUID, VARCHAR],
          volatile: true,
          mainFunction: (_info, input, output) => {
            for (let i = 0; i < input.rowCount; i++) {
              const id = String(input.getColumnVector(0).getItem(i));
              const text = String(input.getColumnVector(1).getItem(i));
              const transport = texts.get(id);
              if (onText) transport?.deliver(text);
              else {
                texts.delete(id);
                void transport?.close();
              }
              output.setItem(i, null);
            }
            output.flush();
          },
        }),
      );
    await lockDown(conn);
  } catch (err) {
    dispose();
    throw err;
  }
  return { connect: () => instance.connect(), pool, conn, sender, dispose };
}

// n6k_client loads httpfs for its HTTP calls; lockDown stops autoloading.
export async function setUp(
  conn: DuckDBConnection,
  extensions: string[],
): Promise<void> {
  for (const statement of [
    "INSTALL httpfs",
    "LOAD httpfs",
    ...extensions.map((e) => `LOAD ${sql(e)}`),
    `ATTACH ':memory:' AS ${SCRATCH}`,
    `USE ${SCRATCH}`,
    "DETACH memory",
    // The secret manager reads the local filesystem once, on first use; the lockdown disables it.
    "SELECT count(*) FROM duckdb_secrets()",
  ])
    await conn.run(statement);
}

export async function lockDown(conn: DuckDBConnection): Promise<void> {
  for (const statement of LOCKDOWN) await conn.run(statement);
}

// Pages send any SQL here. No local files, HTTP/S3/GCS/R2/Hugging Face, extension
// loads or setting changes; n6k connections, their redials and TEMP secrets still
// work. The filesystem names are those the built-in httpfs registers.
const LOCKDOWN = [
  "SET disabled_filesystems = 'LocalFileSystem,HTTPFileSystem,S3FileSystem,HuggingFaceFileSystem'",
  "SET autoinstall_known_extensions = false",
  "SET autoload_known_extensions = false",
  "SET lock_configuration = true",
];

export const sql = (s: string) => `'${s.replaceAll("'", "''")}'`;

// An in-memory access token for every n6k URL under scope; a newer one replaces it.
export function secretSql(scope: string, token: string): string {
  const name = `n6k_${createHash("sha256").update(scope).digest("hex").slice(0, 16)}`;
  return `CREATE OR REPLACE SECRET ${name} (TYPE n6k, TOKEN ${sql(token)}, SCOPE ${sql(scope)})`;
}

export function within<T>(promise: Promise<T>, what: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(
        () => reject(new Error(`${what}: timed out`)),
        DATA_TIMEOUT_MS,
      ),
    ),
  ]);
}

export const UNAUTHORIZED = "unauthorized";
