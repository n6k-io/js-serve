import { serverN6k } from "@n6k.io/db";
import type { Connect, MetadataFns } from "@n6k.io/ui/duckdb";
import type { Logger } from "./log";
import { timed } from "./page-query";
import { EXTENSION_DIR } from "./paths";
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

export type Native = {
  create: typeof import("@n6k.io/db/native/create-native-duckdb").createNativeDuckDB;
  toWasmShape: typeof import("@n6k.io/db/native-wasm-adapter/adapter").toWasmShape;
  extension: string;
};

type Opened = Engine & {
  dispose: () => void;
  failures: Record<string, string>;
  setTokens: () => Promise<void>;
};

// ws is the source's own URL, for its login; path is what ATTACH dials.
type Spec = { ws: string; path: string; options: Record<string, string> };

export type TokenSource = {
  // Undefined when no login is stored for the server.
  token: (wsUrl: string) => Promise<string | undefined>;
  // The next token() reads the stored login again.
  forget: (wsUrl: string) => void;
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

function attachSql(alias: string, { path: url, options }: Spec): string {
  const opts = Object.entries(options).map(([k, v]) => `${k} ${sql(v)}`);
  return `ATTACH ${sql(url)} AS "${alias.replaceAll('"', '""')}" (TYPE n6k, ${opts.join(", ")})`;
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

// Inverse of wsUrl (@n6k.io/runtime ws-url).
function n6kUrl(ws: string): string | undefined {
  const m = /^ws(s?):\/\/([^?]*)\/ws(\?.*)?$/.exec(ws);
  return m ? `n6k${m[1]}://${m[2]}${m[3] ?? ""}` : undefined;
}

export async function loadNative(): Promise<Native> {
  const [{ createNativeDuckDB }, { toWasmShape }] = await Promise.all([
    import("@n6k.io/db/native/create-native-duckdb"),
    import("@n6k.io/db/native-wasm-adapter/adapter"),
  ]);
  // Each instance gets its own empty secret_directory: logins arrive as in-memory tokens.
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
          duckdbConfig: { ...duckdbConfig, ...opts?.duckdbConfig },
          n6kExtensionPath: extension,
        }),
      toWasmShape,
      extension,
    };
  } finally {
    scratch.dispose();
  }
}

// Per alias: one whose URL cannot be resolved is left out, so only its own reads fail.
function databases(
  props: RootProps,
  failures: Record<string, string>,
): Record<string, Spec> {
  const specs: Record<string, Spec> = {};
  for (const [alias, ws] of Object.entries(props.data)) {
    const url = n6kUrl(ws);
    if (!url) {
      failures[alias] = `${ws} has no n6k:// form`;
      continue;
    }
    const options: Record<string, string> = {
      CATALOG: props.catalogs?.[alias] ?? alias,
    };
    if (props.tokens[alias]) options.TOKEN = props.tokens[alias];
    specs[alias] = { ws, path: url, options };
  }
  return specs;
}

export const UNAUTHORIZED = "unauthorized";

// A page whose source was refused for want of a login is opened again on its
// next request, with whatever login has been stored since.
export function serverData(logins?: TokenSource, log?: Logger): ServerData {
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

  async function open(
    page: string,
    n: Native,
    specs: Record<string, Spec>,
  ): Promise<Opened> {
    const created = await within(n.create({}), "duckdb");
    const failures: Record<string, string> = {};
    const applied = new Map<string, string>();
    const setTokens = async () => {
      for (const [alias, spec] of Object.entries(specs)) {
        if (spec.options.TOKEN) continue;
        try {
          const token = await logins?.token(spec.ws);
          const scope = spec.path.split("?", 1)[0]!;
          if (!token || applied.get(scope) === token) continue;
          await created.conn.run(secretSql(scope, token));
          applied.set(scope, token);
        } catch (err) {
          failures[alias] = messageOf(err);
        }
      }
    };
    await setTokens();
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
      timed(created.conn, n.toWasmShape(created.conn), page, log),
      Object.keys(specs),
    );
    return {
      connect,
      metadataFns,
      failures,
      dispose: created.dispose,
      setTokens,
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
  ): Promise<Opened> {
    const key = JSON.stringify(specs);
    const previous = pages.get(page);
    if (previous?.key === key) return previous.opened;
    const opened = open(page, n, specs);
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
    const specs = databases(props, failures);
    const opened = openFor(page, n, specs);
    try {
      const {
        connect,
        metadataFns,
        failures: attach,
        setTokens,
      } = await opened;
      await setTokens();
      Object.assign(failures, attach);
      const refused = Object.entries(attach).filter(([, m]) =>
        m.includes(UNAUTHORIZED),
      );
      for (const [alias] of refused) logins?.forget(specs[alias]!.ws);
      if (refused.length > 0) forget(page);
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
