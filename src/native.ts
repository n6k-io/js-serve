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

async function install(): Promise<Native> {
  const { toWasmShape } =
    await import("@n6k.io/db/native-wasm-adapter/adapter");
  const instance = await openInstance();
  const conn = await instance.connect();
  const installed = async () => {
    const reader = await conn.runAndReadAll(
      "SELECT install_path, extension_version FROM duckdb_extensions() WHERE extension_name = 'n6k_client'",
    );
    return reader.getRowObjectsJS()[0];
  };
  try {
    const from = `FROM ${sql(REPO)} VERSION ${sql(VERSION)}`;
    await conn.run(`INSTALL n6k_client ${from}`);
    let row = await installed();
    // INSTALL keeps a cached n6k_client even when its version differs.
    if (row?.extension_version !== VERSION) {
      await conn.run(`FORCE INSTALL n6k_client ${from}`);
      row = await installed();
    }
    const extension = row?.install_path;
    if (
      row?.extension_version !== VERSION ||
      typeof extension !== "string" ||
      extension === ""
    )
      throw new Error(`n6k_client ${VERSION} not installed from ${REPO}`);
    return { toWasmShape, extension };
  } finally {
    conn.disconnectSync();
    instance.closeSync();
  }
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

// For DataCore: why native DuckDB is unavailable, in place of throwing.
export function nativeOrReason(log: Logger): () => Promise<Native | string> {
  return () =>
    loadNative().catch((err: unknown) => {
      log.error({ err }, "native DuckDB unavailable");
      return `native DuckDB unavailable: ${messageOf(err)}`;
    });
}
