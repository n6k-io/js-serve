import type { McpServer } from "@modelcontextprotocol/server";
import {
  RESOURCE_MIME_TYPE,
  getUiCapability,
  registerAppResource,
  registerAppTool,
} from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import { PagesError } from "../pages";
import type { PageServer, ServedPage } from "../server";
import { PANEL_URI } from "./panel";
import { Panel, loaderHtml } from "./render";

// Registered before connect (the SDK refuses new capabilities after it) and disabled;
// `enable` lists them only for hosts that render MCP Apps.
export function registerPanel(
  mcp: McpServer,
  server: PageServer,
  pages: (key: string) => ServedPage | undefined,
): { panel: Panel; enable: () => void } {
  const panel = new Panel(server, pages);
  const find = (page: string): ServedPage => {
    const found = pages(page);
    if (!found) throw new PagesError(`no page ${page}`);
    return found;
  };
  const appOnly = {
    ui: { resourceUri: PANEL_URI, visibility: ["app" as const] },
  };

  const registered = [
    registerAppTool(
      mcp,
      "show_page",
      {
        description:
          "Show a page added with set_page in the host's side panel.",
        inputSchema: z.object({ page: z.string() }),
        _meta: {
          ui: { resourceUri: PANEL_URI },
          "com.google.antigravity/ui": {
            entrypoints: [{ type: "aux_pane", title: "n6k" }],
          },
        },
      },
      ({ page }) => {
        find(page);
        return {
          content: [{ type: "text", text: `showing ${page}` }],
          structuredContent: { page },
        };
      },
    ),
    registerAppTool(
      mcp,
      "get_render",
      {
        description:
          "Server render and client module of a page, for the panel.",
        inputSchema: z.object({ page: z.string() }),
        _meta: appOnly,
      },
      async ({ page }) => {
        const render = await panel.render(find(page));
        return {
          content: [{ type: "text", text: `rendered ${page}` }],
          structuredContent: render,
        };
      },
    ),
    registerAppTool(
      mcp,
      "query",
      {
        description:
          "Run a page's SQL on the server, for the panel. Pass `next` back as `cursor` for the remaining rows.",
        inputSchema: z.object({
          page: z.string(),
          sql: z.string(),
          cursor: z.string().optional(),
        }),
        _meta: appOnly,
      },
      async ({ page, sql, cursor }) => ({
        content: [
          { type: "text", text: await panel.query(find(page), sql, cursor) },
        ],
      }),
    ),
    registerAppResource(
      mcp,
      "n6k page",
      PANEL_URI,
      { description: "Panel that shows an n6k-serve page." },
      async () => ({
        contents: [
          {
            uri: PANEL_URI,
            mimeType: RESOURCE_MIME_TYPE,
            text: await loaderHtml(),
            _meta: { ui: { preferredDisplayMode: "fullscreen" } },
          },
        ],
      }),
    ),
  ];
  for (const r of registered) r.disable();

  return {
    panel,
    enable: () => {
      const ui = getUiCapability(mcp.server.getClientCapabilities());
      if (!ui?.mimeTypes?.includes(RESOURCE_MIME_TYPE)) return;
      for (const r of registered) r.enable();
    },
  };
}
