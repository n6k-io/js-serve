import { extensionUrl } from "./mcp-config";
import {
  DATA_TIMEOUT_MS,
  LOCKDOWN,
  UNAUTHORIZED,
  messageOf,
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

export type LoginHooks = {
  // Changes when the stored logins change.
  stamp: () => Promise<string>;
  // A link that starts sign-in for the server, if it offers one.
  signInLink: (wsUrl: string) => Promise<string | undefined>;
};

// One locked-down DuckDB and its n6k connections, by server name. It loads the
// stored logins when it opens; n6k_client refreshes from them.
export class DataConnections {
  private created: Promise<Created> | undefined;
  private openedStamp: string | undefined;
  private readonly ids = new Map<string, string>();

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

  // Logins stored after it opened are not seen; open it again, a little later for
  // queries still running on the old one.
  private reopen(): void {
    const old = this.created;
    this.created = undefined;
    this.ids.clear();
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

  private async dial(name: string, wsUrl: string): Promise<string> {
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
    const [row] = await this.rows(
      `SELECT connection_id::VARCHAR AS id FROM n6k_connect(url => ${sql(extensionUrl(wsUrl))})`,
    );
    const opened = String(row!.id);
    this.ids.set(name, opened);
    return opened;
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
