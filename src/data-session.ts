import { serverN6k } from "@n6k.io/db";
import { statSync } from "node:fs";
import {
  DataConnections,
  DataError,
  RESERVED,
  type Created,
  type LoginHooks,
} from "./data-connections";
import { describeFunctions, describeTables } from "./data-describe";
import {
  checkName,
  extensionUrl,
  loadConfig,
  saveConfig,
  type McpConfig,
} from "./mcp-config";
import {
  messageOf,
  sql,
  type Engine,
  type Lookup,
  type Native,
  type ServerData,
} from "./ssr-data";
import type { RootProps } from "./vite-plugin";

export { DataError } from "./data-connections";

const ident = (name: string) => `"${name.replaceAll('"', '""')}"`;

// The page server's one DuckDB: every page and the MCP data tools read through it,
// by the aliases in the config.
export class DataSession {
  private loaded: McpConfig | undefined;
  private loadedAt: number | undefined;
  private readonly attached = new Set<string>();
  private queue: Promise<unknown> = Promise.resolve();
  private readonly conns: DataConnections;

  constructor(
    readonly file: string,
    private readonly native: () => Promise<Native | string>,
    logins?: LoginHooks,
  ) {
    this.conns = new DataConnections(native, logins, () =>
      this.attached.clear(),
    );
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work);
    this.queue = next.catch(() => {});
    return next;
  }

  private mtime(): number | undefined {
    try {
      return statSync(this.file).mtimeMs;
    } catch {
      return undefined;
    }
  }

  // Read again whenever the file changes, so hand edits apply.
  private config(): McpConfig {
    const at = this.mtime();
    if (!this.loaded || at !== this.loadedAt) {
      this.loaded = loadConfig(this.file);
      this.loadedAt = at;
    }
    return this.loaded;
  }

  private async save(config: McpConfig): Promise<void> {
    await saveConfig(this.file, config);
    this.loaded = config;
    this.loadedAt = this.mtime();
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

  private connect(name: string): Promise<string> {
    return this.conns.connect(name, this.server(name));
  }

  private server(name: string): string {
    const entry = this.config().servers[name];
    if (!entry) throw new DataError(`no server named ${JSON.stringify(name)}`);
    return entry.url;
  }

  private async attachAlias(alias: string): Promise<string> {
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

  private async detachAlias(alias: string): Promise<void> {
    if (!this.attached.delete(alias)) return;
    await this.conns.run(`DETACH DATABASE IF EXISTS ${ident(alias)}`);
  }

  // Attaches what is configured but not yet attached; an alias that fails is left out.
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

  listServers(): Promise<string> {
    return this.serial(async () => {
      const config = this.config();
      const names = Object.keys(config.servers).toSorted();
      if (names.length === 0) return "no servers; add one with add_server";
      const lines: string[] = [];
      for (const name of names) {
        const state = (await this.conns.alive(name))
          ? "connected"
          : "disconnected";
        const aliases = Object.entries(config.aliases)
          .filter(([, a]) => a.server === name)
          .map(([alias]) => alias)
          .toSorted();
        lines.push(
          `${name}: ${config.servers[name]!.url}, ${state}, attached: ${aliases.join(", ") || "none"}`,
        );
      }
      return lines.join("\n");
    });
  }

  addServer(name: string, url: string): Promise<string> {
    return this.serial(async () => {
      checkName("server", name);
      const target = extensionUrl(url);
      const config = this.config();
      if (Object.hasOwn(config.servers, name))
        throw new DataError(
          `a server named ${JSON.stringify(name)} already exists; remove_server it first`,
        );
      for (const [other, entry] of Object.entries(config.servers))
        if (extensionUrl(entry.url) === target)
          throw new DataError(
            `${url} is already added as server ${JSON.stringify(other)}; use that name or remove_server it first`,
          );
      const next: McpConfig = {
        ...config,
        servers: { ...config.servers, [name]: { url } },
      };
      this.loaded = next;
      try {
        await this.connect(name);
      } catch (err) {
        this.loaded = config;
        throw err;
      }
      await this.save(next);
      return `connected ${name} to ${url}. Next: list_catalogs with server ${JSON.stringify(name)}, then attach a catalog to query it. Saved to ${this.file}.`;
    });
  }

  removeServer(name: string): Promise<string> {
    return this.serial(async () => {
      const config = this.config();
      if (!Object.hasOwn(config.servers, name))
        throw new DataError(`no server named ${JSON.stringify(name)}`);
      const aliases = Object.entries(config.aliases)
        .filter(([, a]) => a.server === name)
        .map(([alias]) => alias);
      for (const alias of aliases) await this.detachAlias(alias);
      await this.conns.disconnect(name);
      const servers = { ...config.servers };
      delete servers[name];
      const kept = Object.fromEntries(
        Object.entries(config.aliases).filter(([, a]) => a.server !== name),
      );
      await this.save({ servers, aliases: kept });
      const detached =
        aliases.length > 0 ? ` and its aliases ${aliases.join(", ")}` : "";
      return `removed ${name}${detached} from ${this.file}`;
    });
  }

  private async catalogsOf(name: string): Promise<string[]> {
    const id = await this.connect(name);
    const rows = await this.conns.rows(
      `SELECT catalog_name FROM n6k_list_catalogs(connection => ${sql(id)}::UUID) ORDER BY 1`,
    );
    return rows.map((r) => String(r.catalog_name));
  }

  listCatalogs(server?: string): Promise<string> {
    return this.serial(async () => {
      if (server !== undefined) {
        this.server(server);
        const names = await this.catalogsOf(server);
        return names.length === 0
          ? `${server} serves no catalogs`
          : names.join("\n");
      }
      const lines: string[] = [];
      for (const name of Object.keys(this.config().servers).toSorted()) {
        try {
          for (const catalog of await this.catalogsOf(name))
            lines.push(`${name}.${catalog}`);
        } catch (err) {
          throw new DataError(`${name}: ${messageOf(err)}`);
        }
      }
      return lines.length === 0
        ? "no server serves a catalog"
        : lines.join("\n");
    });
  }

  attach(server: string, catalog: string, alias = catalog): Promise<string> {
    return this.serial(async () => {
      if (catalog === "") throw new DataError("catalog is required");
      checkName("alias", alias);
      if (RESERVED.has(alias))
        throw new DataError(
          `alias ${JSON.stringify(alias)} is reserved; pass another alias`,
        );
      const config = this.config();
      this.server(server);
      const taken = config.aliases[alias];
      if (taken)
        throw new DataError(
          `alias ${JSON.stringify(alias)} is already attached from ${taken.server}`,
        );
      const next: McpConfig = {
        ...config,
        aliases: { ...config.aliases, [alias]: { server, catalog } },
      };
      this.loaded = next;
      let statement: string;
      try {
        statement = await this.attachAlias(alias);
      } catch (err) {
        this.loaded = config;
        throw err;
      }
      await this.save(next);
      const rows = (query: string) => this.conns.rows(query);
      const tables = await describeTables(rows, alias);
      const functions = await describeFunctions(rows, alias);
      let text = `ran \`${statement}\` successfully\n\n${tables}`;
      if (functions !== "") text += `\n\nfunctions:\n${functions}`;
      return text;
    });
  }

  stop(): void {
    this.conns.stop();
  }
}

export function sessionData(session: DataSession): ServerData {
  return {
    engineFor: () => session.engine(),
    forget: () => {},
    stop: () => session.stop(),
  };
}
