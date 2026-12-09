import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Logger } from "../log";
import { remoteForwarding } from "./remote-forwarding";
import type { PageServerClient } from "../page-server/client";

const SQL_INPUT = z.object({
  sql: z.string().describe("DuckDB SQL"),
  timeout_seconds: z
    .number()
    .positive()
    .optional()
    .describe(
      "cancel the statement after this many seconds; default 120. Raise it for a statement known to be slow",
    ),
});

function text(value: string) {
  return { content: [{ type: "text" as const, text: value }] };
}

// Returns the sync that serves the servers' own MCP tools, prompts and docs here.
export function registerData(
  mcp: McpServer,
  pages: PageServerClient,
  log: Logger,
): () => Promise<void> {
  const sync = remoteForwarding(mcp, pages, log);
  const synced = async (reply: Promise<string>) => {
    const value = await reply;
    await sync();
    return text(value);
  };

  mcp.registerTool(
    "list_servers",
    {
      description:
        "List the n6k servers in the config, one per line: name, url, whether it is connected, and the aliases attached from it.",
    },
    () => synced(pages.listServers()),
  );

  mcp.registerTool(
    "add_server",
    {
      description:
        "Connect an n6k server under a name and save it to the config. Needs a login for its host:port.",
      inputSchema: z.object({
        name: z.string().describe("name for the server"),
        url: z
          .string()
          .describe(
            "the server, as n6k://host[:port] (n6ks:// for TLS) or its WebSocket endpoint ws://host:port/ws",
          ),
      }),
    },
    ({ name, url }) => synced(pages.addServer(name, url)),
  );

  mcp.registerTool(
    "remove_server",
    {
      description:
        "Disconnect a server, detach its aliases and remove both from the config. Pages that read those aliases lose their data.",
      inputSchema: z.object({
        name: z.string().describe("server name from list_servers"),
      }),
    },
    ({ name }) => synced(pages.removeServer(name)),
  );

  mcp.registerTool(
    "list_catalogs",
    {
      description:
        "List the catalogs a server serves, one name per line; with no server, every server's as server.catalog. Attach one to query it.",
      inputSchema: z.object({
        server: z
          .string()
          .optional()
          .describe(
            "server name from list_servers; omitted lists every server's",
          ),
      }),
    },
    async ({ server }) => text(await pages.listCatalogs(server)),
  );

  mcp.registerTool(
    "attach",
    {
      description:
        "Attach a server's catalog under an alias and save it to the config; pages read it by that alias. Returns the ATTACH statement run, then under tables: every table the server grants, one per line as alias.schema.table: column TYPE, ..., and under functions: every function it serves, one per line as alias.schema.function(param TYPE, ...): kind. Query those tables and call those functions by that full name.",
      inputSchema: z.object({
        server: z.string().describe("server name from list_servers"),
        catalog: z.string().describe("catalog name from list_catalogs"),
        alias: z
          .string()
          .optional()
          .describe("name for the catalog; defaults to the catalog name"),
      }),
    },
    ({ server, catalog, alias }) =>
      synced(pages.attach(server, catalog, alias)),
  );

  mcp.registerTool(
    "query",
    {
      description:
        "Run DuckDB SQL that returns rows (SELECT, DESCRIBE, SHOW, SUMMARIZE). Returns CSV with a header line, NULL written as NULL, then the row count. Attached tables are read on their server, which applies its row policies; everything else runs in the shared local DuckDB, which keeps its state across calls and cannot read local files.",
      inputSchema: SQL_INPUT,
      annotations: { readOnlyHint: true },
    },
    async ({ sql, timeout_seconds }) =>
      text(await pages.query(sql, timeout_seconds)),
  );

  mcp.registerTool(
    "execute",
    {
      description:
        "Run DuckDB SQL for its effect (CREATE, INSERT, UPDATE, DELETE). Returns the statement and the affected row count. Writes to attached tables go to the server, which refuses what its permissions deny; other objects are local, seen by pages too, and last until the page server stops.",
      inputSchema: SQL_INPUT,
    },
    async ({ sql, timeout_seconds }) =>
      text(await pages.execute(sql, timeout_seconds)),
  );

  mcp.registerTool(
    "restart_server",
    {
      description:
        "Restart the shared page server that serves the pages and holds the data connections. It loads the current n6k-serve code and reconnects the configured servers; tables made with execute are lost.",
    },
    async () => {
      await pages.restart();
      await sync();
      return text(`restarted the page server at ${await pages.baseUrl()}`);
    },
  );

  return sync;
}
