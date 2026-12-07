import { serverN6k } from "@n6k.io/db";
import {
  DataConnections,
  DataError,
  type Created,
  type LoginHooks,
} from "./data-connections";
import { DataRemotes } from "./data-remotes";
import { ConfigFile, type McpConfig } from "./mcp-config";
import {
  messageOf,
  sql,
  type Engine,
  type Lookup,
  type Native,
  type ServerData,
} from "./ssr-data";
import type { RemoteListing, RemoteServer } from "./remote-mcp";
import type { RootProps } from "./vite-plugin";

export { DataError } from "./data-connections";

const ident = (name: string) => `"${name.replaceAll('"', '""')}"`;

// The page server's one DuckDB: every page and the MCP data tools read through it,
// by the aliases in the config. DataSession adds the tools.
export class DataCore {
  protected readonly configFile: ConfigFile;
  protected readonly attached = new Set<string>();
  protected readonly remotes: DataRemotes;
  private queue: Promise<unknown> = Promise.resolve();
  protected readonly conns: DataConnections;

  constructor(
    readonly file: string,
    private readonly native: () => Promise<Native | string>,
    logins?: LoginHooks,
    private readonly version = "dev",
  ) {
    this.configFile = new ConfigFile(file);
    this.conns = new DataConnections(native, logins, () => {
      this.attached.clear();
      this.remotes.closeAll();
    });
    this.remotes = new DataRemotes(this.conns, version);
  }

  protected serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work);
    this.queue = next.catch(() => {});
    return next;
  }

  protected config(): McpConfig {
    return this.configFile.get();
  }

  protected save(config: McpConfig): Promise<void> {
    return this.configFile.save(config);
  }

  // Pages read through these; undefined config errors leave pages without data.
  sources(): RootProps {
    let config: McpConfig;
    try {
      config = this.config();
    } catch {
      return { data: {}, tokens: {} };
    }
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

  protected async connect(name: string): Promise<string> {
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
    this.attached.add(alias);
    return statement;
  }

  protected async detachAlias(alias: string): Promise<void> {
    if (!this.attached.delete(alias)) return;
    await this.conns.run(`DETACH DATABASE IF EXISTS ${ident(alias)}`);
  }

  // Attaches what is configured but not yet attached; an alias that fails is left out.
  protected async attachAll(): Promise<Record<string, string>> {
    const failures: Record<string, string> = {};
    const aliases = Object.keys(this.config().aliases);
    // A second pass re-attaches what a reopen during the first one dropped.
    for (let pass = 0; pass < 2; pass++)
      for (const alias of aliases) {
        if (this.attached.has(alias) || Object.hasOwn(failures, alias))
          continue;
        try {
          await this.attachAlias(alias);
        } catch (err) {
          failures[alias] = messageOf(err);
        }
      }
    return failures;
  }

  engine(): Promise<Lookup> {
    return this.serial(async () => {
      const failures: Record<string, string> = {};
      let config: McpConfig;
      try {
        config = this.config();
      } catch (err) {
        return { engine: undefined, failures, skipped: messageOf(err) };
      }
      const aliases = Object.keys(config.aliases);
      if (aliases.length === 0) return { engine: undefined, failures };
      const n = await this.native();
      if (typeof n === "string")
        return { engine: undefined, failures, skipped: n };
      Object.assign(failures, await this.attachAll());
      let created: Created;
      try {
        created = await this.conns.db();
      } catch (err) {
        return { engine: undefined, failures, skipped: messageOf(err) };
      }
      const engine: Engine = serverN6k(n.toWasmShape(created.conn), aliases);
      return { engine, failures };
    });
  }

  // Every configured server's MCP tools, prompts and docs; a server that cannot connect is left out.
  remoteListing(): Promise<RemoteListing> {
    return this.serial(async () => {
      const names = Object.keys(this.config().servers).toSorted();
      for (const name of names) await this.connect(name).catch(() => {});
      return this.remotes.listing(names);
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

export function sessionData(session: DataCore): ServerData {
  return {
    engineFor: () => session.engine(),
    forget: () => {},
    stop: () => session.stop(),
  };
}
