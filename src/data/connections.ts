import type { DuckDBConnection } from "@duckdb/node-api";
import {
  CONNECT_TIMEOUT_MS,
  DataError,
  ON_CLOSE,
  ON_TEXT,
  UNAUTHORIZED,
  bounded,
  openDuckDB,
  secretSql,
  sql,
  within,
  type Created,
  type Row,
  type Texts,
} from "./duckdb";
import type { Logger } from "../log";
import { LoginRejected } from "../auth/login-tokens";
import { extensionUrl } from "./n6k-url";
import { TextTransport } from "../mcp/remote";
import {
  RETRY_MAX_MS,
  RETRY_MIN_MS,
  type Failed,
  type ServerState,
} from "./server-state";

import { messageOf } from "../errors";
import type { Native } from "../native";

export type LoginHooks = {
  // Undefined when no login is stored for the server.
  token: (wsUrl: string) => Promise<string | undefined>;
  // The next token() reads the stored login again.
  forget: (wsUrl: string) => void;
  // A link that starts sign-in for the server, if it offers one.
  signInLink: (wsUrl: string) => Promise<string | undefined>;
  // Drops the server's stored logins; the names dropped.
  logout: (wsUrl: string) => Promise<string[]>;
  // The issuer that signs in to the server, if it offers sign-in.
  issuer?: (wsUrl: string) => Promise<string | undefined>;
  // Differs once a stored login has changed.
  stamp?: () => string;
};

// The extension URL a token secret applies to: the query is not part of it.
const secretScope = (wsUrl: string) => extensionUrl(wsUrl).split("?", 1)[0]!;

// One locked-down DuckDB and its n6k connections, by server name.
export class DataConnections {
  private created: Promise<Created> | undefined;
  private readonly ids = new Map<string, string>();
  private readonly urls = new Map<string, string>();
  private readonly tokens = new Map<string, string>();
  private readonly mcp = new Set<string>();
  private readonly states = new Map<string, ServerState>();
  private texts: Texts = new Map();

  constructor(
    private readonly native: () => Promise<Native | string>,
    private readonly log: Logger,
    private readonly logins: LoginHooks | undefined,
  ) {}

  serverState(name: string): ServerState | undefined {
    return this.states.get(name);
  }

  // The failure still in force, else undefined. needs-sign-in holds while its stamp is
  // defined and equals the current stamp; on release the state is cleared and the token
  // forgotten. unreachable holds until retryAt. connect() clears the state when the URL changes.
  private blocked(name: string): Failed | undefined {
    const state = this.states.get(name);
    if (state?.kind === "needs-sign-in") {
      if (state.stamp !== undefined && state.stamp === this.logins?.stamp?.())
        return state;
      this.states.delete(name);
      const url = this.urls.get(name);
      if (url) this.logins?.forget(url);
      return undefined;
    }
    if (state?.kind === "unreachable" && Date.now() < state.retryAt)
      return state;
    return undefined;
  }

  db(): Promise<Created> {
    this.created ??= (async () => {
      const n = await this.native();
      if (typeof n === "string") throw new DataError(n);
      return within(openDuckDB(n.extension, this.texts), "duckdb");
    })();
    this.created.catch(() => (this.created = undefined));
    return this.created;
  }

  async rows(query: string): Promise<Row[]> {
    const { conn } = await this.db();
    return bounded(conn, CONNECT_TIMEOUT_MS, "the server call", async () => {
      const reader = await conn.runAndReadAll(query);
      return reader.getRowObjectsJS();
    });
  }

  async run(statement: string): Promise<void> {
    const { conn } = await this.db();
    await bounded(conn, CONNECT_TIMEOUT_MS, "the server call", async () => {
      await conn.run(statement);
    });
  }

  // work on a connection of its own, interrupted after ms.
  async own<T>(
    ms: number,
    what: string,
    work: (conn: DuckDBConnection) => Promise<T>,
  ): Promise<T> {
    const created = await this.db();
    const conn = await created.connect();
    try {
      return await bounded(conn, ms, what, () => work(conn));
    } finally {
      conn.disconnectSync();
    }
  }

  // The access token for wsUrl as an in-memory secret, replaced when it changes.
  private async setToken(wsUrl: string): Promise<void> {
    const token = await this.logins?.token(wsUrl);
    if (!token) return;
    const scope = secretScope(wsUrl);
    if (this.tokens.get(scope) === token) return;
    await this.run(secretSql(scope, token));
    this.tokens.set(scope, token);
  }

  // Re-reads each dialed server's token so a redial finds a current one.
  // Per server: why it is blocked, or why its token refresh failed.
  async refreshTokens(): Promise<Record<string, string>> {
    const failed: Record<string, string> = {};
    for (const [name, wsUrl] of this.urls) {
      const blocked = this.blocked(name);
      if (blocked) {
        failed[name] = blocked.error.message;
        continue;
      }
      const stamp = this.logins?.stamp?.();
      try {
        await this.setToken(wsUrl);
      } catch (err) {
        this.log.warn({ server: name, err }, "token refresh failed");
        if (err instanceof LoginRejected) {
          const next = await this.failure(wsUrl, err, stamp);
          this.states.set(name, next);
          failed[name] = next.error.message;
        } else failed[name] = messageOf(err);
      }
    }
    return failed;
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

  // Each server dialed, by name, with the URL it was dialed at.
  connected(): [string, string][] {
    return [...this.urls];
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
    if (this.urls.get(name) !== wsUrl) this.states.delete(name);
    this.urls.set(name, wsUrl);
    const blocked = this.blocked(name);
    if (blocked) throw blocked.error;
    const before = this.states.get(name);
    const stamp = this.logins?.stamp?.();
    try {
      const id = await this.dialSignedIn(name, wsUrl);
      this.states.set(name, { kind: "connected" });
      return id;
    } catch (err) {
      const next = await this.failure(wsUrl, err, stamp, before);
      this.states.set(name, next);
      throw next.error;
    }
  }

  private async dialSignedIn(name: string, wsUrl: string): Promise<string> {
    try {
      await this.setToken(wsUrl);
      return await this.dial(name, wsUrl);
    } catch (err) {
      if (!messageOf(err).includes(UNAUTHORIZED)) throw err;
    }
    // The login may have been stored or replaced since the token was read.
    this.logins?.forget(wsUrl);
    await this.setToken(wsUrl);
    return await this.dial(name, wsUrl);
  }

  // stamp: the stored logins as they were before the attempt.
  private async failure(
    wsUrl: string,
    err: unknown,
    stamp: string | undefined,
    before?: ServerState,
  ): Promise<Failed> {
    this.log.warn({ err, wsUrl }, "connect failed");
    const message = messageOf(err);
    const rejected = err instanceof LoginRejected;
    if (!rejected && !message.includes(UNAUTHORIZED)) {
      const wait =
        before?.kind === "unreachable"
          ? Math.min(before.wait * 2, RETRY_MAX_MS)
          : RETRY_MIN_MS;
      return {
        kind: "unreachable",
        error: new DataError(`connect to ${wsUrl} failed: ${message}`),
        retryAt: Date.now() + wait,
        wait,
      };
    }
    const { host } = new URL(wsUrl);
    let link: string | undefined;
    let linkFailed = "";
    try {
      link = await this.logins?.signInLink(wsUrl);
    } catch (err) {
      linkFailed = ` (making a sign-in link failed: ${messageOf(err)})`;
      this.log.warn({ err, wsUrl }, "sign-in link failed");
    }
    const why = rejected
      ? "the saved login has expired or was revoked"
      : "no login is saved for it";
    const how = link
      ? `Ask the user to sign in, then retry; nothing needs restarting.\nSign in: ${link}\nOr run: n6kd auth login ${host}`
      : `Ask the user to run \`n6kd auth login ${host}\`, then retry; nothing needs restarting${linkFailed}.`;
    let issuer: string | undefined;
    try {
      issuer = await this.logins?.issuer?.(wsUrl);
    } catch (err) {
      this.log.warn({ err, wsUrl }, "sign-in issuer lookup failed");
    }
    return {
      kind: "needs-sign-in",
      issuer,
      stamp,
      error: new DataError(`${host} needs a sign-in: ${why}. ${how}`),
    };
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
        this.log.info({ server: name, wsUrl, id }, "redialed");
        return id;
      }
      this.ids.delete(name);
    }
    const [row] = await this.rows(
      `SELECT connection_id::VARCHAR AS id, capabilities FROM n6k_connect(url => ${sql(extensionUrl(wsUrl))}, on_text => '${ON_TEXT}', on_close => '${ON_CLOSE}')`,
    );
    const opened = String(row!.id);
    this.ids.set(name, opened);
    this.log.info({ server: name, wsUrl, id: opened }, "connected");
    this.served(name, row!.capabilities);
    return opened;
  }

  async logout(wsUrl: string): Promise<string[]> {
    this.tokens.delete(secretScope(wsUrl));
    return (await this.logins?.logout(wsUrl)) ?? [];
  }

  async disconnect(name: string): Promise<void> {
    const id = this.ids.get(name);
    this.ids.delete(name);
    this.urls.delete(name);
    this.states.delete(name);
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
