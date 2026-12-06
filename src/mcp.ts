import os from "node:os";
import path from "node:path";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { z } from "zod";
import { describeComponent, searchComponents } from "./component-docs";
import { ALIAS, DataArgError, toWsUrl, type DataSource } from "./data-args";
import { registerPanel } from "./mcp-app/register";
import { INSTRUCTIONS } from "./mcp-instructions";
import { PagesError, name } from "./pages";
import { DEFAULT_LAYOUT } from "./paths";
import { FAVICON, sourceUrl } from "./files-route";
import {
  checkPage,
  type Address,
  type PageServer,
  type ServedPage,
  type Site,
} from "./server";

function listing(pages: string[]): string {
  const items = pages.map(
    (page) => `<li><a href="/${page}/">${Bun.escapeHTML(page)}</a></li>`,
  );
  return `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>n6k-serve</title>${FAVICON}</head>
  <body><ul>${items.join("")}</ul></body>
</html>`;
}

export class McpSite implements Site {
  private readonly entries = new Map<string, ServedPage>();
  private readonly data = new Map<string, DataSource>();

  constructor(private readonly onChange: (key: string) => void) {}

  resolve: Site["resolve"] = (pathname) => {
    if (pathname === "/")
      return { kind: "html", body: listing([...this.entries.keys()]) };
    const [, page, ...rest] = pathname.split("/");
    const entry = this.entries.get(page);
    if (!entry) return;
    if (rest.length === 0) return { kind: "redirect", to: `${pathname}/` };
    return { kind: "page", page: entry, rest: `/${rest.join("/")}` };
  };

  page: Site["page"] = (key) => this.entries.get(key);

  setData(alias: string, source: DataSource): void {
    this.data.set(alias, source);
    this.rebuildAll();
  }

  removeData(alias: string): void {
    if (!this.data.delete(alias)) throw new PagesError(`no data ${alias}`);
    this.rebuildAll();
  }

  private rebuildAll(): void {
    for (const page of this.entries.keys()) this.onChange(page);
  }

  list(): { page: string; file: string }[] {
    return [...this.entries].map(([page, { file }]) => ({ page, file }));
  }

  set(page: string, file: string): ServedPage {
    const existing = this.entries.get(page);
    if (existing?.file === file) return existing;
    const served: ServedPage = {
      title: path.basename(file),
      key: page,
      file,
      layout: DEFAULT_LAYOUT,
      layoutProps: { page, source: sourceUrl(page) },
      rootProps: () => ({
        data: Object.fromEntries(
          [...this.data].map(([alias, { url }]) => [alias, url]),
        ),
        tokens: Object.fromEntries(
          [...this.data].map(([alias, { token }]) => [alias, token]),
        ),
        catalogs: Object.fromEntries(
          [...this.data].map(([alias, { catalog }]) => [alias, catalog]),
        ),
      }),
    };
    this.entries.set(page, served);
    if (existing) this.onChange(page);
    return served;
  }

  remove(page: string): void {
    if (!this.entries.delete(page)) throw new PagesError(`no page ${page}`);
    this.onChange(page);
  }
}

const urlOf = (base: string, page: string) => new URL(`${page}/`, base).href;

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
  site: McpSite,
  server: PageServer,
  version: string,
  onClose: () => void,
): void {
  const inlineDir = mkdtempSync(path.join(os.tmpdir(), "n6k-serve-"));
  let address: Address | undefined;
  const mcp = new McpServer(
    { name: "n6k-serve", version },
    { capabilities: { tools: {}, resources: {} }, instructions: INSTRUCTIONS },
  );
  const { panel, enable } = registerPanel(mcp, server, site.page);
  mcp.server.oninitialized = enable;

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
    { description: "List pages, with their URLs once start_server has run." },
    () =>
      text(
        site
          .list()
          .map((p) =>
            address ? { ...p, url: urlOf(address.url, p.page) } : p,
          ),
      ),
  );

  mcp.registerTool(
    "start_server",
    {
      description:
        "Start the HTTP server and return its base URL; each page is served at <base>/<page>/.",
    },
    async () => {
      if (!address) {
        address = await server.listen();
        console.error(`n6k-serve ${address.url}`);
      }
      return text(address.url);
    },
  );

  mcp.registerTool(
    "set_page",
    {
      description:
        "Add or replace a page from an absolute .mdx path or inline mdx content (exactly one) and build it. Returns the build error, if any.",
      inputSchema: z.object({
        page: z.string(),
        path: z.string().optional(),
        mdx: z.string().optional(),
      }),
    },
    async ({ page, path: file, mdx }) => {
      name(page, "page");
      if ((file === undefined) === (mdx === undefined))
        throw new PagesError("pass exactly one of path or mdx");
      let abs: string;
      if (mdx === undefined) {
        abs = file ?? "";
        if (!path.isAbsolute(abs))
          throw new PagesError(`${abs}: path must be absolute`);
        if (!abs.endsWith(".mdx"))
          throw new PagesError(`${abs}: not an .mdx file`);
        if (!existsSync(abs)) throw new PagesError(`${abs}: no such file`);
      } else {
        abs = path.join(inlineDir, `${page}.mdx`);
        await Bun.write(abs, mdx);
      }
      panel.invalidate(page);
      await checkPage(server, site.set(page, abs));
      return text(`set ${page}`);
    },
  );

  mcp.registerTool(
    "set_data",
    {
      description:
        "Attach server catalog `catalog` (default: `alias`) from a n6k(s):// or ws(s):// URL as `alias`. Rebuilds and reloads every page.",
      inputSchema: z.object({
        alias: z.string(),
        url: z.string(),
        token: z.string(),
        catalog: z.string().optional(),
      }),
    },
    ({ alias, url, token, catalog = alias }) => {
      if (!ALIAS.test(alias))
        throw new PagesError(
          `alias ${JSON.stringify(alias)} must match ${ALIAS.source}`,
        );
      if (!ALIAS.test(catalog))
        throw new PagesError(
          `catalog ${JSON.stringify(catalog)} must match ${ALIAS.source}`,
        );
      let ws: string;
      try {
        ws = toWsUrl(url, "set_data");
      } catch (err) {
        if (err instanceof DataArgError) throw new PagesError(err.message);
        throw err;
      }
      if (!URL.canParse(ws))
        throw new PagesError(`${JSON.stringify(url)} is not a URL`);
      site.setData(alias, { url: ws, catalog, token });
      return text(`set data ${alias}`);
    },
  );

  mcp.registerTool(
    "remove_data",
    {
      description: "Detach a data source. Rebuilds and reloads every page.",
      inputSchema: z.object({ alias: z.string() }),
    },
    ({ alias }) => {
      site.removeData(alias);
      return text(`removed data ${alias}`);
    },
  );

  mcp.registerTool(
    "remove_page",
    {
      description: "Remove a page.",
      inputSchema: z.object({ page: z.string() }),
    },
    ({ page }) => {
      site.remove(page);
      panel.invalidate(page);
      return text(`removed ${page}`);
    },
  );

  const transport = new StdioServerTransport();
  // eslint-disable-next-line unicorn/prefer-add-event-listener -- Transport has no addEventListener
  transport.onclose = () => {
    void server.stop();
    rmSync(inlineDir, { recursive: true, force: true });
    onClose();
  };
  void mcp.connect(transport);
}
