import { McpServer } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";
import { describeComponent, searchComponents } from "./component-docs";
import { PANEL_META, hasPanel, registerPanel, shown } from "./mcp-app/register";
import { INSTRUCTIONS } from "./mcp-instructions";
import type { PageServerClient } from "./page-server-client";

const SET_PAGE =
  "Add or replace a page from mdx content and build it. `attach` maps each alias the SQL uses (`biglake` in `biglake.sales.orders`) to its source: a server URL (n6k(s):// or ws(s)://) when the catalog has the alias's name, otherwise { path: URL, catalog }. Aliases can share one URL. It is written into the page's frontmatter, so pass it here or in frontmatter, not both. Pages persist across restarts. Returns the build error, if any. Where the host has a side panel, the page shows there: give the user its URL only if they ask for a link or to publish it. Otherwise the result is the page's URL.";

const ATTACH = z
  .record(
    z.string(),
    z.union([
      z.string(),
      z.object({ path: z.string(), catalog: z.string().optional() }),
    ]),
  )
  .optional();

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
      inputSchema: z.object({
        page: z.string(),
        mdx: z.string(),
        attach: ATTACH,
      }),
      _meta: PANEL_META,
    },
    async ({ page, mdx, attach }) => {
      const url = await pages.setPage(page, mdx, attach);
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

  const transport = new StdioServerTransport();
  // eslint-disable-next-line unicorn/prefer-add-event-listener -- Transport has no addEventListener
  transport.onclose = onClose;
  void mcp.connect(transport);
}
