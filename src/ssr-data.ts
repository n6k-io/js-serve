import os from "node:os";
import path from "node:path";
import { serverN6k } from "@n6k.io/db";
import type { Connect, MetadataFns } from "@n6k.io/ui/duckdb";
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
  engineFor: (props: RootProps) => Promise<Lookup>;
  stop: () => void;
};

type TokenFn = (alias: string, url: string) => Promise<string> | undefined;

type Native = {
  create: typeof import("@n6k.io/db/native/create-native-duckdb").createNativeDuckDB;
  toWasmShape: typeof import("@n6k.io/db/native-wasm-adapter/adapter").toWasmShape;
  extension: string;
};

type Opened = Engine & {
  dispose: () => void;
  failures: Record<string, string>;
};

type Spec = { path: string; options: Record<string, string> };

export const DATA_TIMEOUT_MS = 10_000;
const REPO =
  process.env.N6K_EXTENSION_REPO ??
  "https://storage.googleapis.com/n6k-duckdb-release";
const EXTENSION_DIR = path.join(os.homedir(), ".cache", "n6k-serve", "duckdb");

const messageOf = (err: unknown) =>
  err instanceof Error ? err.message : String(err);

const sql = (s: string) => `'${s.replaceAll("'", "''")}'`;

function attachSql(alias: string, { path: url, options }: Spec): string {
  const opts = Object.entries(options).map(([k, v]) => `${k} ${sql(v)}`);
  return `ATTACH ${sql(url)} AS "${alias.replaceAll('"', '""')}" (TYPE n6k, ${opts.join(", ")})`;
}

function within<T>(promise: Promise<T>, what: string): Promise<T> {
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

// Inverse of wsUrl (@n6k.io/runtime ws-url).
function n6kUrl(ws: string): string | undefined {
  const m = /^ws(s?):\/\/([^?]*)\/ws(\?.*)?$/.exec(ws);
  return m ? `n6k${m[1]}://${m[2]}${m[3] ?? ""}` : undefined;
}

async function loadNative(): Promise<Native> {
  const [{ createNativeDuckDB }, { toWasmShape }] = await Promise.all([
    import("@n6k.io/db/native/create-native-duckdb"),
    import("@n6k.io/db/native-wasm-adapter/adapter"),
  ]);
  const duckdbConfig = { extension_directory: EXTENSION_DIR };
  const scratch = await createNativeDuckDB({ duckdbConfig });
  try {
    await scratch.conn.run(`INSTALL n6k_client FROM ${sql(REPO)}`);
    const reader = await scratch.conn.runAndReadAll(
      "SELECT install_path FROM duckdb_extensions() WHERE extension_name = 'n6k_client'",
    );
    const extension = reader.getRowObjectsJS()[0]?.install_path;
    if (typeof extension !== "string" || extension === "")
      throw new Error(`n6k_client not installed from ${REPO}`);
    return {
      create: (opts) =>
        createNativeDuckDB({
          ...opts,
          duckdbConfig,
          n6kExtensionPath: extension,
        }),
      toWasmShape,
      extension,
    };
  } finally {
    scratch.dispose();
  }
}

export function serverData(token?: TokenFn): ServerData {
  let native: Promise<Native | string> | undefined;
  let current: { key: string; opened: Promise<Opened> } | undefined;
  const logged = new Set<string>();
  const logOnce = (message: string) => {
    if (logged.has(message)) return;
    logged.add(message);
    console.error(`ssr: ${message}`);
  };

  const nativeOnce = () =>
    (native ??= loadNative().catch((err: unknown) => {
      const message = `native DuckDB unavailable: ${messageOf(err)}`;
      logOnce(message);
      return message;
    }));

  // Per alias: one whose URL or token cannot be resolved is left out, so only its own reads fail.
  async function databases(
    props: RootProps,
    failures: Record<string, string>,
  ): Promise<Record<string, Spec>> {
    const out: Record<string, Spec> = {};
    for (const [alias, ws] of Object.entries(props.data)) {
      try {
        const url = n6kUrl(ws);
        if (!url) throw new Error(`${ws} has no n6k:// form`);
        const secret = props.oidc?.includes(alias)
          ? await within(
              token?.(alias, ws) ?? Promise.reject(new Error("no token source")),
              "token",
            )
          : props.tokens[alias];
        const options: Record<string, string> = {
          CATALOG: props.catalogs?.[alias] ?? alias,
        };
        if (secret) options.TOKEN = secret;
        out[alias] = { path: url, options };
      } catch (err) {
        failures[alias] = messageOf(err);
      }
    }
    return out;
  }

  async function open(n: Native, specs: Record<string, Spec>): Promise<Opened> {
    const created = await within(n.create({}), "duckdb");
    const failures: Record<string, string> = {};
    await Promise.all(
      Object.entries(specs).map(([alias, spec]) =>
        within(created.conn.run(attachSql(alias, spec)), "attach").catch(
          (err: unknown) => void (failures[alias] = messageOf(err)),
        ),
      ),
    );
    const { connect, metadataFns } = serverN6k(
      n.toWasmShape(created.conn),
      Object.keys(specs),
    );
    return { connect, metadataFns, failures, dispose: created.dispose };
  }

  function openFor(n: Native, specs: Record<string, Spec>): Promise<Opened> {
    const key = JSON.stringify(specs);
    if (current?.key === key) return current.opened;
    const previous = current;
    const opened = open(n, specs);
    current = { key, opened };
    // In-flight renders may still hold the previous connection. The delay does not bound them:
    // renderPage's module loading is unbounded, so a slower render reads from a disposed connection.
    if (previous)
      setTimeout(
        () =>
          void previous.opened.then(
            (o) => o.dispose(),
            () => {},
          ),
        DATA_TIMEOUT_MS,
      );
    return opened;
  }

  async function engineFor(props: RootProps): Promise<Lookup> {
    const failures: Record<string, string> = {};
    if (Object.keys(props.data).length === 0)
      return { engine: undefined, failures };
    const n = await nativeOnce();
    if (typeof n === "string")
      return { engine: undefined, failures, skipped: n };
    const specs = await databases(props, failures);
    const opened = openFor(n, specs);
    try {
      const { connect, metadataFns, failures: attach } = await opened;
      Object.assign(failures, attach);
      for (const [alias, message] of Object.entries(failures))
        logOnce(`no server data for ${alias}: ${message}`);
      return { engine: { connect, metadataFns }, failures };
    } catch (err) {
      if (current?.opened === opened) current = undefined;
      const message = messageOf(err);
      logOnce(`no server data: ${message}`);
      return { engine: undefined, failures, skipped: message };
    }
  }

  return {
    engineFor,
    stop: () =>
      void current?.opened.then(
        (o) => o.dispose(),
        () => {},
      ),
  };
}
