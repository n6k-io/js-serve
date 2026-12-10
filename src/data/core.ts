import { serverN6k } from "@n6k.io/db";
import { DataConnections, type LoginHooks } from "./connections";
import { DataError, sql, type Created } from "./duckdb";
import { messageOf } from "../errors";
import { DataRemotes } from "./remotes";
import type { Logger } from "../log";
import type { McpConfig } from "../mcp/config";
import { timed } from "./page-query";
import type { Native } from "../native";
import type { Engine, Lookup, ServerData } from "./server-data";
import type { RemoteListing, RemoteServer } from "../mcp/remote";
import type { DataSources } from "../render/vite-plugin";

const ident = (name: string) => `"${name.replaceAll('"', '""')}"`;

export type Listed = RemoteListing & { errors: Record<string, string> };

// Under LoginTokens' 60s refresh margin, so a redial always finds a fresh token.
const RECHECK_MS = 30_000;

const attachKey = ({ server, catalog }: { server: string; catalog: string }) =>
  `${server}\0${catalog}`;

// One DuckDB that pages, and with DataSession the MCP data tools, read through,
// by the aliases in the config.
export class DataCore {
  // alias -> attachKey of what it was attached from.
  protected readonly attached = new Map<string, string>();
  protected readonly remotes: DataRemotes;
  private queue: Promise<unknown> = Promise.resolve();
  protected readonly conns: DataConnections;

  constructor(
    private readonly read: () => McpConfig,
    private readonly native: () => Promise<Native | string>,
    protected readonly log: Logger,
    logins?: LoginHooks,
    version = "dev",
  ) {
    this.conns = new DataConnections(native, log, logins);
    this.remotes = new DataRemotes(this.conns, version);
  }

  // Changes to servers, connections and aliases, one at a time; each server call in them is bounded.
  protected serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work);
    this.queue = next.then(
      () => {},
      () => {},
    );
    return next;
  }

  protected config(): McpConfig {
    return this.read();
  }

  // Pages read through these; a broken config is an error on every page.
  sources(): DataSources {
    const config = this.config();
    const entries = Object.entries(config.aliases);
    return {
      data: Object.fromEntries(
        entries.map(([a, { server }]) => [a, config.servers[server]!.url]),
      ),
      tokens: {},
      catalogs: Object.fromEntries(
        entries.map(([a, { catalog }]) => [a, catalog]),
      ),
    };
  }

  // After a sign-in, start on a new DuckDB so nothing dialed before it is reused.
  private rebuildOnSignIn(): void {
    if (!this.conns.signInArrived()) return;
    this.log.info("sign-in arrived; rebuilding the DuckDB");
    this.remotes.closeAll();
    this.attached.clear();
    this.checked = undefined;
    this.conns.reset();
  }

  protected async connect(name: string): Promise<string> {
    this.rebuildOnSignIn();
    const id = await this.conns.connect(name, this.server(name));
    try {
      await this.remotes.sync(name);
    } catch (err) {
      throw new DataError(`mcp session with ${name}: ${messageOf(err)}`);
    }
    return id;
  }

  protected server(name: string): string {
    const entry = this.config().servers[name];
    if (!entry) throw new DataError(`no server named ${JSON.stringify(name)}`);
    return entry.url;
  }

  protected async attachAlias(alias: string): Promise<string> {
    const { server, catalog } = this.config().aliases[alias]!;
    const id = await this.connect(server);
    const statement = `ATTACH '' AS ${ident(alias)} (TYPE n6k, CONNECTION ${sql(id)}, CATALOG ${sql(catalog)})`;
    try {
      await this.conns.run(statement);
    } catch (err) {
      throw new DataError(`\`${statement}\` failed: ${messageOf(err)}`);
    }
    this.attached.set(alias, attachKey({ server, catalog }));
    return statement;
  }

  protected async detachAlias(alias: string): Promise<void> {
    if (!this.attached.delete(alias)) return;
    await this.conns.run(`DETACH DATABASE IF EXISTS ${ident(alias)}`);
  }

  // For an alias not in the config: a database by that name is left from before the file changed, or attached with
  // execute, and DuckDB would refuse to attach over it.
  protected async dropStale(alias: string): Promise<void> {
    this.attached.delete(alias);
    await this.conns.run(`DETACH DATABASE IF EXISTS ${ident(alias)}`);
  }

  // Drops connections and aliases the config no longer has, or has changed.
  private async prune(config: McpConfig): Promise<void> {
    for (const [name, url] of this.conns.connected())
      if (config.servers[name]?.url !== url) {
        this.remotes.close(name);
        await this.conns.disconnect(name);
      }
    for (const [alias, key] of this.attached) {
      const entry = config.aliases[alias];
      if (!entry || attachKey(entry) !== key) await this.detachAlias(alias);
    }
  }

  // Attaches what is configured but not yet attached; an alias that fails is left out.
  protected async attachAll(): Promise<Record<string, string>> {
    const failures: Record<string, string> = {};
    this.rebuildOnSignIn();
    await this.prune(this.config());
    const refused = await this.conns.refreshTokens();
    for (const [alias, { server }] of Object.entries(this.config().aliases)) {
      if (refused[server]) failures[alias] = refused[server];
      if (this.attached.has(alias)) continue;
      try {
        await this.attachAlias(alias);
      } catch (err) {
        failures[alias] = messageOf(err);
      }
    }
    return failures;
  }

  // The config last attached without failures, and when; see engine().
  private checked: { key: string; at: number } | undefined;

  // A page read goes straight to the pool while the config is unchanged and
  // was attached cleanly within RECHECK_MS; otherwise it attaches first.
  async engine(page: string): Promise<Lookup> {
    let config: McpConfig;
    try {
      config = this.config();
    } catch (err) {
      return { engine: undefined, failures: {}, skipped: messageOf(err) };
    }
    const key = JSON.stringify(config);
    const { checked } = this;
    if (checked?.key === key && Date.now() - checked.at < RECHECK_MS)
      return this.lookup(page, config, {});
    return this.serial(async () => {
      if (Object.keys(config.aliases).length === 0)
        return { engine: undefined, failures: {} };
      const n = await this.native();
      if (typeof n === "string")
        return { engine: undefined, failures: {}, skipped: n };
      const failures = await this.attachAll();
      this.checked =
        Object.keys(failures).length === 0
          ? { key, at: Date.now() }
          : undefined;
      const found = await this.lookup(page, config, failures);
      return { ...found, signIn: this.signIn(config, failures) };
    });
  }

  private signIn(
    config: McpConfig,
    failures: Record<string, string>,
  ): Record<string, string> {
    const issuers: Record<string, string> = {};
    for (const alias of Object.keys(failures)) {
      const state = this.conns.serverState(config.aliases[alias]!.server);
      if (state?.kind === "needs-sign-in" && state.issuer)
        issuers[alias] = state.issuer;
    }
    return issuers;
  }

  private async lookup(
    page: string,
    config: McpConfig,
    failures: Record<string, string>,
  ): Promise<Lookup> {
    const aliases = Object.keys(config.aliases);
    if (aliases.length === 0) return { engine: undefined, failures };
    const n = await this.native();
    if (typeof n === "string")
      return { engine: undefined, failures, skipped: n };
    let created: Created;
    try {
      created = await this.conns.db();
    } catch (err) {
      return { engine: undefined, failures, skipped: messageOf(err) };
    }
    const engine: Engine = serverN6k(
      timed(created.pool, n.toWasmShape, page, this.log),
      aliases,
    );
    return { engine, failures };
  }

  // Every configured server's MCP tools, prompts and docs; errors names each server that could not connect, and why.
  remoteListing(): Promise<Listed> {
    return this.serial(async () => {
      const names = Object.keys(this.config().servers).toSorted();
      const errors: Record<string, string> = {};
      for (const name of names)
        try {
          await this.connect(name);
        } catch (err) {
          errors[name] = messageOf(err);
          this.log.warn({ server: name, err }, "connect failed");
        }
      return { ...this.remotes.listing(names), errors };
    });
  }

  // The session serving local, reconnected if it dropped.
  remoteFor(local: string): Promise<RemoteServer> {
    return this.serial(async () => {
      const name = this.remotes.owner(local);
      if (name === undefined) throw new DataError(`no server serves ${local}`);
      await this.connect(name);
      const remote = this.remotes.get(name);
      if (!remote) throw new DataError(`${name} no longer serves ${local}`);
      return remote;
    });
  }

  stop(): void {
    this.remotes.closeAll();
    this.conns.stop();
  }
}

// A fixed set of sources, as `n6k-serve page` reads them: one server per URL.
export function sourcesConfig(sources: DataSources): McpConfig {
  const config: McpConfig = { servers: {}, aliases: {} };
  const names = new Map<string, string>();
  for (const [alias, url] of Object.entries(sources.data)) {
    let server = names.get(url);
    if (server === undefined) {
      server = `${new URL(url).host.replaceAll(/[^\w-]/g, "_")}_${names.size}`;
      names.set(url, server);
      config.servers[server] = { url };
    }
    config.aliases[alias] = {
      server,
      catalog: sources.catalogs?.[alias] ?? alias,
    };
  }
  return config;
}

export function sessionData(session: DataCore): ServerData {
  return {
    engineFor: (page) => session.engine(page),
    stop: () => session.stop(),
  };
}
