import type { DuckDBConnection } from "@duckdb/node-api";
import pkg from "../package.json";
import { openInstance, sql } from "./data/duckdb";
import { messageOf } from "./errors";
import type { Logger } from "./log";

export type Native = {
  toWasmShape: typeof import("@n6k.io/db/native-wasm-adapter/adapter").toWasmShape;
  extension: string;
};

export const REPO =
  process.env.N6K_EXTENSION_REPO ??
  "https://storage.googleapis.com/n6k-duckdb-release";
export const VERSION = pkg.n6kClient;

// INSTALL keeps a cached extension even when its version differs, so a mismatch is forced.
async function installExtension(
  conn: DuckDBConnection,
  name: string,
): Promise<string> {
  const installed = async () => {
    const reader = await conn.runAndReadAll(
      `SELECT install_path, extension_version FROM duckdb_extensions() WHERE extension_name = ${sql(name)}`,
    );
    return reader.getRowObjectsJS()[0];
  };
  const from = `FROM ${sql(REPO)} VERSION ${sql(VERSION)}`;
  await conn.run(`INSTALL ${name} ${from}`);
  let row = await installed();
  if (row?.extension_version !== VERSION) {
    await conn.run(`FORCE INSTALL ${name} ${from}`);
    row = await installed();
  }
  const extension = row?.install_path;
  if (
    row?.extension_version !== VERSION ||
    typeof extension !== "string" ||
    extension === ""
  )
    throw new Error(`${name} ${VERSION} not installed from ${REPO}`);
  return extension;
}

async function withConn<T>(
  work: (conn: DuckDBConnection) => Promise<T>,
): Promise<T> {
  const instance = await openInstance();
  const conn = await instance.connect();
  try {
    return await work(conn);
  } finally {
    conn.disconnectSync();
    instance.closeSync();
  }
}

async function install(): Promise<Native> {
  const { toWasmShape } =
    await import("@n6k.io/db/native-wasm-adapter/adapter");
  const extension = await withConn((conn) =>
    installExtension(conn, "n6k_client"),
  );
  return { toWasmShape, extension };
}

const SERVER_PLATFORMS = ["osx_arm64", "linux_amd64", "linux_arm64"];

export function platformError(platform: string): string | undefined {
  if (SERVER_PLATFORMS.includes(platform)) return undefined;
  return `n6k_server is not published for ${platform}; it is for ${SERVER_PLATFORMS.join(", ")}`;
}

async function installServer(): Promise<string> {
  return withConn(async (conn) => {
    const reader = await conn.runAndReadAll("PRAGMA platform");
    const refused = platformError(
      String(reader.getRowObjectsJS()[0]?.platform),
    );
    if (refused) throw new Error(refused);
    return installExtension(conn, "n6k_server");
  });
}

let installed: Promise<Native> | undefined;

// Installs n6k_client once per process; a failure is tried again on the next call.
export function loadNative(): Promise<Native> {
  installed ??= install().catch((err: unknown) => {
    installed = undefined;
    throw err;
  });
  return installed;
}

let server: Promise<string> | undefined;

// The n6k_server extension's path, installed once per process; a failure is tried again on the next call.
export function loadServer(): Promise<string> {
  server ??= installServer().catch((err: unknown) => {
    server = undefined;
    throw err;
  });
  return server;
}

// For DataCore: why native DuckDB is unavailable, in place of throwing.
export function nativeOrReason(log: Logger): () => Promise<Native | string> {
  return () =>
    loadNative().catch((err: unknown) => {
      log.error({ err }, "native DuckDB unavailable");
      return `native DuckDB unavailable: ${messageOf(err)}`;
    });
}
