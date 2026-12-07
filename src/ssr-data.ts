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
  engineFor: (page: string, props: RootProps) => Promise<Lookup>;
  forget: (page: string) => void;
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
  setSecrets: (secrets: Secrets) => Promise<Record<string, string>>;
};

type Spec = { path: string; options: Record<string, string> };

// Signed-in tokens by n6k server scope, with the aliases that read through each.
// They live in `TYPE n6k` secrets, not on the ATTACH, so a refreshed token
// replaces the secret instead of the database; redials pick it up.
type Secrets = Record<string, { token: string; aliases: string[] }>;

export const DATA_TIMEOUT_MS = 10_000;
const REPO =
  process.env.N6K_EXTENSION_REPO ??
  "https://storage.googleapis.com/n6k-duckdb-release";
const EXTENSION_DIR = path.join(os.homedir(), ".cache", "n6k-serve", "duckdb");

// Pages send any SQL here. No local files, HTTP/S3/GCS/R2/Hugging Face, extension
// loads or setting changes; n6k connections, their redials and TEMP secrets still
// work. The filesystem names are those the built-in httpfs registers.
const LOCKDOWN = [
  "SET disabled_filesystems = 'LocalFileSystem,HTTPFileSystem,S3FileSystem,HuggingFaceFileSystem'",
  "SET autoinstall_known_extensions = false",
  "SET autoload_known_extensions = false",
  "SET lock_configuration = true",
];

const messageOf = (err: unknown) =>
  err instanceof Error ? err.message : String(err);

const sql = (s: string) => `'${s.replaceAll("'", "''")}'`;

function secretSql(scope: string, token: string): string {
  const name = `n6k_${Bun.hash(scope).toString(36)}`;
  return `CREATE OR REPLACE SECRET ${name} (TYPE n6k, TOKEN ${sql(token)}, SCOPE ${sql(scope)})`;
}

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
  // One database per page, kept until the page's sources change or it is removed.
  const pages = new Map<string, { key: string; opened: Promise<Opened> }>();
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
  ): Promise<{ specs: Record<string, Spec>; secrets: Secrets }> {
    const specs: Record<string, Spec> = {};
    const secrets: Secrets = {};
    for (const [alias, ws] of Object.entries(props.data)) {
      try {
        const url = n6kUrl(ws);
        if (!url) throw new Error(`${ws} has no n6k:// form`);
        const options: Record<string, string> = {
          CATALOG: props.catalogs?.[alias] ?? alias,
        };
        const pending = props.tokens[alias] ? undefined : token?.(alias, ws);
        if (pending) {
          const signedIn = await within(pending, "token");
          if (signedIn) {
            const scope = url.split("?", 1)[0]!;
            secrets[scope] ??= { token: signedIn, aliases: [] };
            secrets[scope].aliases.push(alias);
          }
        } else if (props.tokens[alias]) {
          options.TOKEN = props.tokens[alias];
        }
        specs[alias] = { path: url, options };
      } catch (err) {
        failures[alias] = messageOf(err);
      }
    }
    return { specs, secrets };
  }

  async function open(
    n: Native,
    specs: Record<string, Spec>,
    secrets: Secrets,
  ): Promise<Opened> {
    const created = await within(n.create({}), "duckdb");
    const applied = new Map<string, string>();
    const setSecrets = async (next: Secrets) => {
      const failed: Record<string, string> = {};
      for (const [scope, { token: value, aliases }] of Object.entries(next)) {
        if (applied.get(scope) === value) continue;
        try {
          await within(created.conn.run(secretSql(scope, value)), "secret");
          applied.set(scope, value);
        } catch (err) {
          for (const alias of aliases) failed[alias] = messageOf(err);
        }
      }
      return failed;
    };
    const failures = await setSecrets(secrets);
    await Promise.all(
      Object.entries(specs)
        .filter(([alias]) => !Object.hasOwn(failures, alias))
        .map(([alias, spec]) =>
          within(created.conn.run(attachSql(alias, spec)), "attach").catch(
            (err: unknown) => void (failures[alias] = messageOf(err)),
          ),
        ),
    );
    // After the attaches: a first ATTACH needs the local filesystem.
    for (const statement of LOCKDOWN) await created.conn.run(statement);
    const { connect, metadataFns } = serverN6k(
      n.toWasmShape(created.conn),
      Object.keys(specs),
    );
    return {
      connect,
      metadataFns,
      failures,
      dispose: created.dispose,
      setSecrets,
    };
  }

  // In-flight renders may still hold the connection. The delay does not bound them:
  // renderPage's module loading is unbounded, so a slower render reads from a disposed connection.
  function disposeLater(opened: Promise<Opened>): void {
    setTimeout(
      () =>
        void opened.then(
          (o) => o.dispose(),
          () => {},
        ),
      DATA_TIMEOUT_MS,
    );
  }

  function openFor(
    page: string,
    n: Native,
    specs: Record<string, Spec>,
    secrets: Secrets,
  ): Promise<Opened> {
    const key = JSON.stringify(specs);
    const previous = pages.get(page);
    if (previous?.key === key) return previous.opened;
    const opened = open(n, specs, secrets);
    pages.set(page, { key, opened });
    if (previous) disposeLater(previous.opened);
    return opened;
  }

  function forget(page: string): void {
    const previous = pages.get(page);
    if (!previous) return;
    pages.delete(page);
    disposeLater(previous.opened);
  }

  async function engineFor(page: string, props: RootProps): Promise<Lookup> {
    const failures: Record<string, string> = {};
    if (Object.keys(props.data).length === 0)
      return { engine: undefined, failures };
    const n = await nativeOnce();
    if (typeof n === "string")
      return { engine: undefined, failures, skipped: n };
    const { specs, secrets } = await databases(props, failures);
    const opened = openFor(page, n, specs, secrets);
    try {
      const {
        connect,
        metadataFns,
        failures: attach,
        setSecrets,
      } = await opened;
      Object.assign(failures, attach, await setSecrets(secrets));
      for (const [alias, message] of Object.entries(failures))
        logOnce(`no server data for ${alias}: ${message}`);
      return { engine: { connect, metadataFns }, failures };
    } catch (err) {
      if (pages.get(page)?.opened === opened) pages.delete(page);
      const message = messageOf(err);
      logOnce(`no server data: ${message}`);
      return { engine: undefined, failures, skipped: message };
    }
  }

  return {
    engineFor,
    forget,
    stop: () => {
      for (const { opened } of pages.values())
        void opened.then(
          (o) => o.dispose(),
          () => {},
        );
      pages.clear();
    },
  };
}
