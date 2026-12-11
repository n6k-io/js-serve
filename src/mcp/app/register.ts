import type { McpServer } from "@modelcontextprotocol/server";
import {
  RESOURCE_MIME_TYPE,
  RESOURCE_URI_META_KEY,
  getUiCapability,
  registerAppResource,
  registerAppTool,
} from "@modelcontextprotocol/ext-apps/server";
import { z } from "zod";
import type { PageServerClient } from "../../page-server/client";
import { PagesError } from "../../page-server/pages";
import { START_PREFIX } from "../../request";
import { panelHtml } from "./panel-html";
import { rootCssPath } from "../../http/client-route";

const PANEL_URI = "ui://n6k-serve/page";
// The panel loads its modules from this server; hosts block origins its CSP does not list.
export function panelCsp(base: string) {
  const { port } = new URL(base);
  const hosts = ["127.0.0.1", "localhost"];
  const http = hosts.map((h) => `http://${h}:${port}`);
  return {
    resourceDomains: http,
    connectDomains: [...http, ...hosts.map((h) => `ws://${h}:${port}`)],
  };
}

export const PANEL_META = {
  ui: { resourceUri: PANEL_URI },
  [RESOURCE_URI_META_KEY]: PANEL_URI,
  "com.google.antigravity/ui": {
    entrypoints: [{ type: "aux_pane", title: "n6k" }],
  },
};

export function shown(base: string, token: string, page: string, text: string) {
  return {
    content: [{ type: "text" as const, text }],
    structuredContent: {
      page,
      status: "shown in the side panel",
      url: new URL(`${page}/`, base).href,
      token,
      client: new URL(START_PREFIX + encodeURIComponent(page), base).href,
    },
    _meta: { ui: { resourceUri: PANEL_URI } },
  };
}

export function hasPanel(mcp: McpServer): boolean {
  const ui = getUiCapability(mcp.server.getClientCapabilities());
  return ui?.mimeTypes?.includes(RESOURCE_MIME_TYPE) ?? false;
}

export function registerPanel(mcp: McpServer, pages: PageServerClient) {
  const tool = registerAppTool(
    mcp,
    "show_page",
    {
      description:
        "Show a page in the side panel. Not needed after set_page or update_page if the page is already shown: it refreshes itself.",
      inputSchema: z.object({ page: z.string() }),
      _meta: PANEL_META,
    },
    async ({ page }) => {
      const listed = await pages.listPages();
      if (!listed.some((p) => p.page === page))
        throw new PagesError(`no page ${page}`);
      return shown(
        await pages.baseUrl(),
        pages.pageToken(page),
        page,
        `showing ${page}`,
      );
    },
  );
  const resource = registerAppResource(
    mcp,
    "n6k page",
    PANEL_URI,
    { description: "Panel that shows an n6k-serve page." },
    async () => {
      const base = await pages.baseUrl();
      return {
        contents: [
          {
            uri: PANEL_URI,
            mimeType: RESOURCE_MIME_TYPE,
            text: await panelHtml(
              pages.dev,
              new URL(rootCssPath(pages.dev), base).href,
            ),
            _meta: {
              ui: {
                preferredDisplayMode: "fullscreen",
                csp: panelCsp(base),
              },
              "openai/ui": {
                permissions: { loopbackNetwork: {} },
                availableDisplayModes: ["inline", "fullscreen"],
                preferredDisplayMode: "fullscreen",
              },
            },
          },
        ],
      };
    },
  );
  return { tool, resource };
}
