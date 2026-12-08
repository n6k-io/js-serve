import type { Connect, MetadataFns } from "@n6k.io/ui/duckdb";
import { openInstance } from "./data-duckdb";
import type { Logger } from "./log";
import type { RootProps } from "./vite-plugin";

export type Engine = { connect: Connect; metadataFns: MetadataFns };

// `failures`: per-alias reasons a source has no server data. `skipped`: why the page has none at all.
// `engine` undefined without `skipped` means the page has no data sources.
export type Lookup = {
  engine: Engine | undefined;
  failures: Record<string, string>;
  skipped?: string;
};

export type ServerData = {
  engineFor: (page: string, props: RootProps) => Promise<Lookup>;
  stop: () => void;
};

export const NO_DATA: ServerData = {
  engineFor: async () => ({ engine: undefined, failures: {} }),
  stop: () => {},
};

export type Native = {
  toWasmShape: typeof import("@n6k.io/db/native-wasm-adapter/adapter").toWasmShape;
  extension: string;
};

export const DATA_TIMEOUT_MS = 10_000;
const REPO =
  process.env.N6K_EXTENSION_REPO ??
  "https://storage.googleapis.com/n6k-duckdb-release";

// Pages send any SQL here. No local files, HTTP/S3/GCS/R2/Hugging Face, extension
// loads or setting changes; n6k connections, their redials and TEMP secrets still
// work. The filesystem names are those the built-in httpfs registers.
export const LOCKDOWN = [
  "SET disabled_filesystems = 'LocalFileSystem,HTTPFileSystem,S3FileSystem,HuggingFaceFileSystem'",
  "SET autoinstall_known_extensions = false",
  "SET autoload_known_extensions = false",
  "SET lock_configuration = true",
];

export const messageOf = (err: unknown) =>
  err instanceof Error ? err.message : String(err);

export const sql = (s: string) => `'${s.replaceAll("'", "''")}'`;

// An in-memory access token for every n6k URL under scope; a newer one replaces it.
export function secretSql(scope: string, token: string): string {
  const name = `n6k_${Bun.hash(scope).toString(36)}`;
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

export const UNAUTHORIZED = "unauthorized";
