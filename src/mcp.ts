import { McpServer } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";
import { describeComponent, searchComponents } from "./component-docs";
import { PANEL_META, hasPanel, registerPanel, shown } from "./mcp-app/register";
import { INSTRUCTIONS } from "./mcp-instructions";
import type { Logger } from "./log";
import { registerData } from "./mcp-data";
import { logTraffic } from "./mcp-log";
import type { PageServerClient } from "./page-server-client";

const SET_PAGE_BASE =
  "Add or replace a page from mdx content and build it. Its SQL reads the catalogs attached with `attach`, by alias (`biglake` in `biglake.sales.orders`); every page sees every alias. Pages have no `attach:` frontmatter. Pages persist across restarts.";
const SET_PAGE_PANEL = `${SET_PAGE_BASE} Returns the build error, if any. The page shows in the side panel: give the user its URL only if they ask for a link or to publish it.`;
const SET_PAGE_URL = `${SET_PAGE_BASE} Returns the build error, if any, or the page's URL.`;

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

export function startMcp(
  pages: PageServerClient,
  version: string,
  onClose: () => void,
  log: Logger,
  app: boolean | undefined,
): void {
  const mcp = new McpServer(
    { name: "n6k-serve", version },
    {
      capabilities: { tools: {}, resources: {}, prompts: {} },
      instructions: INSTRUCTIONS,
    },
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

  const panel = () => app ?? hasPanel(mcp);
  const setPage = mcp.registerTool(
    "set_page",
    {
      description: SET_PAGE_PANEL,
      inputSchema: z.object({ page: z.string(), mdx: z.string() }),
      _meta: PANEL_META,
    },
    async ({ page, mdx }) => {
      const url = await pages.setPage(page, mdx);
      return panel()
        ? shown(
            await pages.baseUrl(),
            await pages.viewKey(),
            page,
            `set ${page}`,
          )
        : text(url);
    },
  );
  const panelParts = registerPanel(mcp, pages);
  // Assigned rather than update()d: update() sends list_changed, and the client has listed nothing yet.
  const settlePanel = () => {
    if (panel()) return;
    panelParts.tool.enabled = false;
    panelParts.resource.enabled = false;
    setPage.description = SET_PAGE_URL;
    setPage._meta = undefined;
  };
  if (app === undefined) mcp.server.oninitialized = settlePanel;
  else settlePanel();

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

  const sync = registerData(mcp, pages, log);

  const transport = new StdioServerTransport();
  // eslint-disable-next-line unicorn/prefer-add-event-listener -- Transport has no addEventListener
  transport.onclose = onClose;
  void mcp.connect(transport).then(() => {
    logTraffic(transport, log);
    return sync();
  });
}
