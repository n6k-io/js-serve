import { openInstance, sql } from "./data-duckdb";
import { messageOf } from "./errors";
import type { Logger } from "./log";

export type Native = {
  toWasmShape: typeof import("@n6k.io/db/native-wasm-adapter/adapter").toWasmShape;
  extension: string;
};

const REPO =
  process.env.N6K_EXTENSION_REPO ??
  "https://storage.googleapis.com/n6k-duckdb-release";

async function install(): Promise<Native> {
  const { toWasmShape } =
    await import("@n6k.io/db/native-wasm-adapter/adapter");
  const instance = await openInstance();
  const conn = await instance.connect();
  try {
    await conn.run(`INSTALL n6k_client FROM ${sql(REPO)}`);
    const reader = await conn.runAndReadAll(
      "SELECT install_path FROM duckdb_extensions() WHERE extension_name = 'n6k_client'",
    );
    const extension = reader.getRowObjectsJS()[0]?.install_path;
    if (typeof extension !== "string" || extension === "")
      throw new Error(`n6k_client not installed from ${REPO}`);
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
