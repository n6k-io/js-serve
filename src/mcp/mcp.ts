import { McpServer } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { customAlphabet } from "nanoid";
import { z } from "zod";
import { describeComponents, searchComponents } from "./component-docs";
import { PANEL_META, hasPanel, registerPanel, shown } from "./app/register";
import { INSTRUCTIONS } from "./instructions";
import { PAGE_GUIDE } from "./page-guide";
import { applyEdits } from "./edits";
import type { Logger } from "../log";
import { registerData } from "./data";
import { logTraffic } from "./log";
import { PagesError } from "../page-server/pages";
import type { PageServerClient } from "../page-server/client";
import { messageOf } from "../errors";
import { CHECK_WAIT_MS, MAX_CHECK_MS, renderReport } from "../render/report";

const newPageId = customAlphabet("0123456789abcdefghijklmnopqrstuvwxyz", 12);

const SET_PAGE_BASE =
  "Add a page from mdx content and build it; the reply starts with its id. Pass `page`, an id from an earlier set_page or list_pages, to replace that page instead. Give the page a title with `title:` in the frontmatter. Its SQL reads the catalogs attached with `attach`, by alias (`biglake` in `biglake.sales.orders`); every page sees every alias. Pages have no `attach:` frontmatter. Pages persist across restarts. Read page_guide before your first set_page.";
const SET_PAGE_CHECK = `It is then rendered with ${CHECK_WAIT_MS}ms of data. The reply says what was checked and lists errors, which break that part of the page: fix them and set_page again. Parts still loading are not errors: check_page checks them with a longer wait.`;
const PANEL_SHOWN =
  "The page shows in the side panel: give the user its URL only if they ask for a link or to publish it.";
const SET_PAGE_PANEL = `${SET_PAGE_BASE} Returns the build error, if any. ${SET_PAGE_CHECK} ${PANEL_SHOWN}`;
const SET_PAGE_URL = `${SET_PAGE_BASE} Returns the build error, if any, or the page's URL. ${SET_PAGE_CHECK}`;
const UPDATE_PAGE_BASE =
  "Change a page by replacing text in its mdx, then build and check it as set_page does, with the same reply. Each edit's old_text must occur exactly once in the mdx as it stands when that edit is applied: include enough surrounding text to make it unique. Edits apply in order; if any fails, nothing is stored. get_page returns the current mdx. Prefer this to set_page for small changes.";
const UPDATE_PAGE_PANEL = `${UPDATE_PAGE_BASE} ${PANEL_SHOWN}`;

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

export function createMcp(
  pages: PageServerClient,
  version: string,
  log: Logger,
  app: boolean | undefined,
): { mcp: McpServer; sync: () => Promise<void> } {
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
    "describe_components",
    {
      description: "Props and description of each named component or control.",
      inputSchema: z.object({ names: z.array(z.string()).min(1) }),
    },
    ({ names }) => text(describeComponents(names)),
  );

  mcp.registerTool(
    "page_guide",
    { description: "How to write a readable page, with an example." },
    () => text(PAGE_GUIDE),
  );

  mcp.registerTool(
    "list_pages",
    { description: "List pages: id, title and URL." },
    async () => text(await pages.listPages()),
  );

  mcp.registerTool(
    "get_page",
    {
      description: "A page's mdx, as set_page or update_page last stored it.",
      inputSchema: z.object({ page: z.string() }),
    },
    async ({ page }) => text(await pages.getPage(page)),
  );

  const panel = () => app ?? hasPanel(mcp);
  const store = async (id: string, mdx: string) => {
    let set: Awaited<ReturnType<typeof pages.setPage>>;
    try {
      set = await pages.setPage(id, mdx);
    } catch (err) {
      // The page is stored even when its build fails; the id lets the fix replace it.
      throw new PagesError(`id: ${id}\n${messageOf(err)}`, { cause: err });
    }
    const { url, check } = set;
    const report = renderReport(check, {
      page: id,
      head: "Checked:",
      stacks: false,
    });
    return panel()
      ? shown(
          await pages.baseUrl(),
          pages.pageToken(id),
          id,
          `id: ${id}\n${report}`,
        )
      : text(`id: ${id}\n${url}\n${report}`);
  };
  const setPage = mcp.registerTool(
    "set_page",
    {
      description: SET_PAGE_PANEL,
      inputSchema: z.object({
        mdx: z.string(),
        page: z.string().optional(),
      }),
      _meta: PANEL_META,
    },
    async ({ page, mdx }) => {
      const listed = page === undefined ? [] : await pages.listPages();
      if (page !== undefined && !listed.some((p) => p.page === page))
        throw new PagesError(
          `no page ${page}; omit page to add a new one, or list_pages for the ids`,
        );
      return store(page ?? newPageId(), mdx);
    },
  );
  const updatePage = mcp.registerTool(
    "update_page",
    {
      description: UPDATE_PAGE_PANEL,
      inputSchema: z.object({
        page: z.string(),
        edits: z
          .array(z.object({ old_text: z.string(), new_text: z.string() }))
          .min(1),
      }),
      _meta: PANEL_META,
    },
    async ({ page, edits }) =>
      store(page, applyEdits(await pages.getPage(page), edits)),
  );
  const panelParts = registerPanel(mcp, pages);
  // Assigned rather than update()d: update() sends list_changed, and the client has listed nothing yet.
  const settlePanel = () => {
    if (panel()) return;
    panelParts.tool.enabled = false;
    panelParts.resource.enabled = false;
    setPage.description = SET_PAGE_URL;
    setPage._meta = undefined;
    updatePage.description = UPDATE_PAGE_BASE;
    updatePage._meta = undefined;
  };
  if (app === undefined) mcp.server.oninitialized = settlePanel;
  else settlePanel();

  mcp.registerTool(
    "check_page",
    {
      description: `Render a page again, waiting up to timeout_ms (at most ${MAX_CHECK_MS}) for its data, and report what was checked, errors with their stack traces (stacks: false leaves them out), and parts still loading.`,
      inputSchema: z.object({
        page: z.string(),
        timeout_ms: z.number().int().positive().max(MAX_CHECK_MS),
        stacks: z.boolean().default(true),
      }),
    },
    async ({ page, timeout_ms, stacks }) =>
      text(
        renderReport(await pages.checkPage(page, timeout_ms), {
          page,
          head: `Checked ${page}:`,
          stacks,
        }),
      ),
  );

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
  return { mcp, sync };
}

export function startMcp(
  pages: PageServerClient,
  version: string,
  onClose: () => void,
  log: Logger,
  app: boolean | undefined,
): () => Promise<void> {
  const { mcp, sync } = createMcp(pages, version, log, app);
  const transport = new StdioServerTransport();
  // eslint-disable-next-line unicorn/prefer-add-event-listener -- Transport has no addEventListener
  transport.onclose = onClose;
  void mcp.connect(transport).then(() => logTraffic(transport, log));
  return sync;
}
