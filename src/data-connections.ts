import { extensionUrl } from "./mcp-config";
import {
  LOCKDOWN,
  messageOf,
  secretSql,
  sql,
  within,
  type Native,
} from "./ssr-data";

export type Created = Awaited<ReturnType<Native["create"]>>;
export type Row = Record<string, unknown>;

export class DataError extends Error {}

// The default database, named so that `memory`, the usual n6kd catalog, is free as an alias.
export const SCRATCH = "scratch";
export const RESERVED = new Set([SCRATCH, "system", "temp"]);

// One locked-down DuckDB and its n6k connections, by server name.
export class DataConnections {
  private created: Promise<Created> | undefined;
  private readonly ids = new Map<string, string>();
  private readonly tokens = new Map<string, string>();

  constructor(
    private readonly native: () => Promise<Native | string>,
    private readonly token?: (wsUrl: string) => Promise<string> | undefined,
  ) {}

  db(): Promise<Created> {
    this.created ??= (async () => {
      const n = await this.native();
      if (typeof n === "string") throw new DataError(n);
      const created = await within(
        n.create({ path: `:memory:${SCRATCH}` }),
        "duckdb",
      );
      // The secret manager reads the local filesystem once, on first use; the lockdown disables it.
      await created.conn.run("SELECT count(*) FROM duckdb_secrets()");
      for (const statement of LOCKDOWN) await created.conn.run(statement);
      return created;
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

  async setSecret(wsUrl: string): Promise<void> {
    const pending = this.token?.(wsUrl);
    if (!pending) return;
    const value = await within(pending, "token");
    if (!value) return;
    const scope = extensionUrl(wsUrl);
    if (this.tokens.get(scope) === value) return;
    await this.run(secretSql(scope, value));
    this.tokens.set(scope, value);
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

  async connect(name: string, wsUrl: string): Promise<string> {
    await this.setSecret(wsUrl);
    const id = this.ids.get(name);
    if (id !== undefined) {
      const row = await this.state(id);
      if (row?.alive === true) return id;
      if (row) {
        await this.rows(`SELECT * FROM n6k_reconnect(${sql(id)})`);
        return id;
      }
      this.ids.delete(name);
    }
    try {
      const [row] = await this.rows(
        `SELECT connection_id::VARCHAR AS id FROM n6k_connect(url => ${sql(extensionUrl(wsUrl))})`,
      );
      const opened = String(row!.id);
      this.ids.set(name, opened);
      return opened;
    } catch (err) {
      const message = messageOf(err);
      const { host } = new URL(wsUrl);
      if (message.includes("unauthorized"))
        throw new DataError(
          `connect to ${wsUrl}: no login for ${host}. Sign in, or run \`n6kd auth login ${host}\`: ${message}`,
        );
      throw new DataError(`connect to ${wsUrl}: ${message}`);
    }
  }

  async disconnect(name: string): Promise<void> {
    const id = this.ids.get(name);
    this.ids.delete(name);
    if (id !== undefined)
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
