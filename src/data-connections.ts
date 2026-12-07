import type { DuckDBConnection } from "@duckdb/node-api";
import { extensionUrl } from "./mcp-config";
import { EXTENSION_DIR, secretDir } from "./paths";
import { TextTransport } from "./remote-mcp";
import {
  DATA_TIMEOUT_MS,
  LOCKDOWN,
  UNAUTHORIZED,
  messageOf,
  sql,
  within,
  type Native,
} from "./ssr-data";

export type Created = {
  conn: DuckDBConnection;
  // n6k_send_text runs here, so a send never waits behind a query on conn.
  sender: DuckDBConnection;
  dispose: () => void;
};
export type Row = Record<string, unknown>;

export class DataError extends Error {}

// The default database, in memory under this name so that `memory`, the usual n6kd catalog, is free as an alias.
export const SCRATCH = "scratch";
export const RESERVED = new Set([SCRATCH, "system", "temp"]);

const ON_TEXT = "n6k_serve_on_text";
const ON_CLOSE = "n6k_serve_on_close";

export type LoginHooks = {
  // Changes when the stored logins change.
  stamp: () => Promise<string>;
  // A link that starts sign-in for the server, if it offers one.
  signInLink: (wsUrl: string) => Promise<string | undefined>;
};

type Texts = Map<string, TextTransport>;

async function openDuckDB(extension: string, texts: Texts): Promise<Created> {
  const { DuckDBInstance, DuckDBScalarFunction, UUID, VARCHAR } =
    await import("@duckdb/node-api");
  const instance = await DuckDBInstance.create(":memory:", {
    allow_unsigned_extensions: "true",
    extension_directory: EXTENSION_DIR,
    secret_directory: secretDir(),
  });
  const conn = await instance.connect();
  const sender = await instance.connect();
  const dispose = () => {
    sender.disconnectSync();
    conn.disconnectSync();
    instance.closeSync();
  };
  try {
    // httpfs gives n6k_client the POST its token refresh needs.
    for (const statement of [
      "INSTALL httpfs",
      "LOAD httpfs",
      `LOAD ${sql(extension)}`,
      `ATTACH ':memory:' AS ${SCRATCH}`,
      `USE ${SCRATCH}`,
      "DETACH memory",
      // The secret manager reads the local filesystem once, on first use; the lockdown disables it.
      "SELECT count(*) FROM duckdb_secrets()",
    ])
      await conn.run(statement);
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
    for (const statement of LOCKDOWN) await conn.run(statement);
  } catch (err) {
    dispose();
    throw err;
  }
  return { conn, sender, dispose };
}

// One locked-down DuckDB and its n6k connections, by server name. It loads the
// stored logins when it opens; n6k_client refreshes from them.
export class DataConnections {
  private created: Promise<Created> | undefined;
  private openedStamp: string | undefined;
  private readonly ids = new Map<string, string>();
  private readonly mcp = new Set<string>();
  private texts: Texts = new Map();

  constructor(
    private readonly native: () => Promise<Native | string>,
    private readonly logins: LoginHooks | undefined,
    private readonly onReopen: () => void,
  ) {}

  db(): Promise<Created> {
    this.created ??= (async () => {
      this.openedStamp = await this.logins?.stamp();
      const n = await this.native();
      if (typeof n === "string") throw new DataError(n);
      return within(openDuckDB(n.extension, this.texts), "duckdb");
    })();
    this.created.catch(() => (this.created = undefined));
    return this.created;
  }

  async rows(query: string): Promise<Row[]> {
    const { conn } = await this.db();
    const reader = await conn.runAndReadAll(query);
    return reader.getRowObjectsJS();
  }

  async run(statement: string): Promise<void> {
    const { conn } = await this.db();
    await conn.run(statement);
  }

  // Logins stored after it opened are not seen; open it again, a little later for
  // queries still running on the old one.
  private reopen(): void {
    const old = this.created;
    this.created = undefined;
    this.ids.clear();
    this.mcp.clear();
    for (const transport of this.texts.values()) void transport.close();
    this.texts = new Map();
    this.onReopen();
    setTimeout(
      () =>
        void old?.then(
          (c) => c.dispose(),
          () => {},
        ),
      DATA_TIMEOUT_MS,
    );
  }

  private async loginsChanged(): Promise<boolean> {
    if (!this.logins) return false;
    return (await this.logins.stamp()) !== this.openedStamp;
  }

  private async state(id: string): Promise<Row | undefined> {
    const [row] = await this.rows(
      `SELECT alive FROM n6k_connections() WHERE connection_id = ${sql(id)}::UUID`,
    );
    return row;
  }

  async alive(name: string): Promise<boolean> {
    const id = this.ids.get(name);
    if (id === undefined) return false;
    const row = await this.state(id);
    return row?.alive === true;
  }

  servesMcp(name: string): boolean {
    return this.mcp.has(name);
  }

  // The server's MCP channel; a new one once the connection has been redialed.
  transport(name: string): TextTransport {
    const id = this.ids.get(name);
    if (id === undefined) throw new DataError(`${name} is not connected`);
    let transport = this.texts.get(id);
    if (!transport || transport.isClosed) {
      transport = new TextTransport(async (text) => {
        const { sender } = await this.db();
        await sender.run(
          `SELECT * FROM n6k_send_text(${sql(id)}::UUID, ${sql(text)})`,
        );
      });
      this.texts.set(id, transport);
    }
    return transport;
  }

  async connect(name: string, wsUrl: string): Promise<string> {
    try {
      return await this.dial(name, wsUrl);
    } catch (err) {
      if (
        !messageOf(err).includes(UNAUTHORIZED) ||
        !(await this.loginsChanged())
      )
        throw await this.explain(wsUrl, err);
    }
    this.reopen();
    try {
      return await this.dial(name, wsUrl);
    } catch (err) {
      throw await this.explain(wsUrl, err);
    }
  }

  private async explain(wsUrl: string, err: unknown): Promise<DataError> {
    const message = messageOf(err);
    if (!message.includes(UNAUTHORIZED))
      return new DataError(`connect to ${wsUrl}: ${message}`);
    const { host } = new URL(wsUrl);
    const link = await this.logins?.signInLink(wsUrl).catch(() => {});
    const how = link
      ? `Give the user this link to sign in, then retry: ${link} (or they run \`n6kd auth login ${host}\`)`
      : `Ask the user to run \`n6kd auth login ${host}\`, then retry`;
    return new DataError(
      `connect to ${wsUrl}: no login for ${host}. ${how}. ${message}`,
    );
  }

  private served(name: string, capabilities: unknown): void {
    if (Array.isArray(capabilities) && capabilities.includes("mcp"))
      this.mcp.add(name);
    else this.mcp.delete(name);
  }

  private async dial(name: string, wsUrl: string): Promise<string> {
    const id = this.ids.get(name);
    if (id !== undefined) {
      const row = await this.state(id);
      if (row?.alive === true) return id;
      if (row) {
        // on_close runs on the extension's thread: landing after the redial, it would end the new session.
        const old = this.texts.get(id);
        if (old) {
          await old.whenClosed(1000);
          await old.close();
          this.texts.delete(id);
        }
        const [again] = await this.rows(
          `SELECT capabilities FROM n6k_reconnect(${sql(id)})`,
        );
        this.served(name, again?.capabilities);
        return id;
      }
      this.ids.delete(name);
    }
    const [row] = await this.rows(
      `SELECT connection_id::VARCHAR AS id, capabilities FROM n6k_connect(url => ${sql(extensionUrl(wsUrl))}, on_text => '${ON_TEXT}', on_close => '${ON_CLOSE}')`,
    );
    const opened = String(row!.id);
    this.ids.set(name, opened);
    this.served(name, row!.capabilities);
    return opened;
  }

  async disconnect(name: string): Promise<void> {
    const id = this.ids.get(name);
    this.ids.delete(name);
    this.mcp.delete(name);
    if (id === undefined) return;
    void this.texts.get(id)?.close();
    this.texts.delete(id);
    await this.rows(`SELECT * FROM n6k_disconnect(${sql(id)})`);
  }

  stop(): void {
    void this.created?.then(
      (c) => c.dispose(),
      () => {},
    );
    this.created = undefined;
  }
}
