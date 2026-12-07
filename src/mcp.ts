import { McpServer } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";
import { describeComponent, searchComponents } from "./component-docs";
import { PANEL_META, hasPanel, registerPanel, shown } from "./mcp-app/register";
import { INSTRUCTIONS } from "./mcp-instructions";
import type { PageServerClient } from "./page-server-client";

const SET_PAGE =
  "Add or replace a page from mdx content and build it. Its SQL reads the catalogs attached with `attach`, by alias (`biglake` in `biglake.sales.orders`); every page sees every alias. Pages have no `attach:` frontmatter. Pages persist across restarts. Returns the build error, if any. Where the host has a side panel, the page shows there: give the user its URL only if they ask for a link or to publish it. Otherwise the result is the page's URL.";

function text(value: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: typeof value === "string" ? value : JSON.stringify(value),
      },
    ],
  };
}

function registerData(mcp: McpServer, pages: PageServerClient): void {
  mcp.registerTool(
    "list_servers",
    {
      description:
        "List the n6k servers in the config, one per line: name, url, whether it is connected, and the aliases attached from it.",
    },
    async () => text(await pages.listServers()),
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
          .describe("the server's WebSocket endpoint, as ws://host:port/ws"),
      }),
    },
    async ({ name, url }) => text(await pages.addServer(name, url)),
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
    async ({ name }) => text(await pages.removeServer(name)),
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
    async ({ server, catalog, alias }) =>
      text(await pages.attach(server, catalog, alias)),
  );
}

export function startMcp(
  pages: PageServerClient,
  version: string,
  onClose: () => void,
): void {
  const mcp = new McpServer(
    { name: "n6k-serve", version },
    { capabilities: { tools: {}, resources: {} }, instructions: INSTRUCTIONS },
  );

  mcp.registerTool(
    "search_components",
    {
      description:
        "Search components and controls by name or description; omit query to list all.",
      inputSchema: z.object({ query: z.string().optional() }),
    },
    ({ query }) => text(searchComponents(query)),
  );

  mcp.registerTool(
    "describe_component",
    {
      description: "Props and description of one component or control.",
      inputSchema: z.object({ name: z.string() }),
    },
    ({ name: component }) => text(describeComponent(component)),
  );

  mcp.registerTool(
    "list_pages",
    { description: "List pages with their URLs." },
    async () => text(await pages.listPages()),
  );

  mcp.registerTool(
    "set_page",
    {
      description: SET_PAGE,
      inputSchema: z.object({ page: z.string(), mdx: z.string() }),
      _meta: PANEL_META,
    },
    async ({ page, mdx }) => {
      const url = await pages.setPage(page, mdx);
      return hasPanel(mcp)
        ? shown(
            await pages.baseUrl(),
            await pages.viewKey(),
            page,
            `set ${page}`,
          )
        : text(url);
    },
  );
  registerPanel(mcp, pages);

  mcp.registerTool(
    "sign_in",
    {
      description:
        "Links that sign the user in to the data sources a page reads. Give the user each link to open in their browser; the page loads once they have signed in. Call it when the page asks the user to sign in.",
      inputSchema: z.object({ page: z.string() }),
    },
    async ({ page }) => {
      const signIns = await pages.signIns(page);
      if (signIns.length === 0) return text(`${page}: already signed in`);
      return text(
        signIns
          .map(({ issuer, url }) => `Sign in to ${issuer}: ${url}`)
          .join("\n"),
      );
    },
  );

  mcp.registerTool(
    "remove_page",
    {
      description: "Remove a page.",
      inputSchema: z.object({ page: z.string() }),
    },
    async ({ page }) => text(await pages.removePage(page)),
  );

  registerData(mcp, pages);

  const transport = new StdioServerTransport();
  // eslint-disable-next-line unicorn/prefer-add-event-listener -- Transport has no addEventListener
  transport.onclose = onClose;
  void mcp.connect(transport);
}
