import { RESERVED } from "./data-connections";
import { DataCore, DataError } from "./data-core";
import { csv, describeFunctions, describeTables } from "./data-describe";
import { checkName, extensionUrl, type McpConfig } from "./mcp-config";
import { messageOf, sql } from "./ssr-data";

export { DataError, sessionData } from "./data-core";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

// The MCP data tools, as text for the agent.
export class DataSession extends DataCore {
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
        const tools = this.remotes.tools(name).length;
        lines.push(
          `${name}: ${config.servers[name]!.url}, ${state}, ${plural(tools, "tool")}, attached: ${aliases.join(", ") || "none"}`,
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
      this.configFile.hold(next);
      try {
        await this.connect(name);
      } catch (err) {
        this.configFile.hold(config);
        throw err;
      }
      await this.save(next);
      const served = this.remotes.tools(name);
      const also =
        served.length > 0
          ? `; also serves ${plural(served.length, "MCP tool")}: ${served.join(", ")}`
          : "";
      return `connected ${name} to ${url}${also}. Next: list_catalogs with server ${JSON.stringify(name)}, then attach a catalog to query it. Saved to ${this.file}.`;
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
      this.remotes.close(name);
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
        if (names.length === 0) return `${server} serves no catalogs`;
        const lines: string[] = [];
        for (const catalog of names)
          lines.push(await this.remotes.catalogLine(server, catalog, catalog));
        return lines.join("\n");
      }
      const lines: string[] = [];
      for (const name of Object.keys(this.config().servers).toSorted()) {
        try {
          for (const catalog of await this.catalogsOf(name))
            lines.push(
              await this.remotes.catalogLine(
                name,
                `${name}.${catalog}`,
                catalog,
              ),
            );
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
      this.configFile.hold(next);
      let statement: string;
      try {
        statement = await this.attachAlias(alias);
      } catch (err) {
        this.configFile.hold(config);
        throw err;
      }
      await this.save(next);
      const docs = await this.remotes.get(server)?.catalog(server, catalog);
      const rows = (query: string) => this.conns.rows(query);
      const tables = await describeTables(rows, alias, catalog, docs?.docs);
      const functions = await describeFunctions(rows, alias);
      let text = `ran \`${statement}\` successfully\n\n`;
      if (docs?.docs.description) text += `${docs.docs.description}\n\n`;
      text += tables;
      if (functions !== "") text += `\n\nfunctions:\n${functions}`;
      if (docs) text += `\n\nfull hints and examples: ${docs.uri}`;
      return text;
    });
  }

  // Attached tables read on their server; everything else runs in the local scratch database.
  query(statement: string): Promise<string> {
    return this.serial(async () => {
      await this.attachAll();
      const { conn } = await this.conns.db();
      return csv(await conn.runAndReadAll(statement));
    });
  }

  execute(statement: string): Promise<string> {
    return this.serial(async () => {
      await this.attachAll();
      const { conn } = await this.conns.db();
      const result = await conn.run(statement);
      return `ran \`${statement}\` successfully, ${plural(result.rowsChanged, "row")} affected`;
    });
  }
}
