import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Subprocess } from "bun";
import { rmSync } from "node:fs";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { pino } from "pino";
import { createMcp } from "../mcp";
import {
  setReply,
  spawnMcp,
  stopPageServer,
  tempHome,
  type Mcp,
  tokenHeader,
} from "../mcp-harness";
import type { PageServerClient } from "../page-server-client";
import { QUERY_PREFIX, httpConnection } from "../query-wire";

const MCP_APPS = {
  extensions: {
    "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] },
  },
};
const PANEL_URI = "ui://n6k-serve/page";
const ORIGIN = { Origin: "https://abc.claudemcpcontent.com" };
const BASE = "http://127.0.0.1:4321/";
const N6KD = Bun.which("n6kd");
const PORT = 20_000 + Math.floor(Math.random() * 20_000);

function fakePages(): PageServerClient {
  const stored = new Set<string>();
  const fake = {
    baseUrl: async () => BASE,
    pageToken: (page: string) => `tok-${page}`,
    listPages: async () =>
      [...stored].map((page) => ({
        page,
        title: page,
        url: `${BASE}${page}/`,
      })),
    setPage: async (page: string) => {
      stored.add(page);
      return {
        url: `${BASE}${page}/?token=tok-${page}`,
        check: {
          sources: [],
          errors: [],
          queryErrors: [],
          pending: [],
          hasData: false,
          waitMs: 0,
        },
      };
    },
    remoteListing: async () => ({
      tools: [],
      prompts: [],
      resources: [],
      errors: {},
    }),
  };
  return fake as unknown as PageServerClient;
}

async function connect(app: boolean | undefined, capabilities: object) {
  const { mcp } = createMcp(fakePages(), "0", pino({ enabled: false }), app);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client(
    { name: "test", version: "0" },
    { capabilities: capabilities as never },
  );
  const notifications: string[] = [];
  client.fallbackNotificationHandler = async (n) => {
    notifications.push(n.method);
  };
  await mcp.connect(serverSide);
  await client.connect(clientSide);
  return { client, notifications };
}

for (const app of [undefined, true, false]) {
  for (const capabilities of [MCP_APPS, {}]) {
    const on = app ?? capabilities === MCP_APPS;
    test(`panel ${on ? "on" : "off"}: app=${app}, client ${capabilities === MCP_APPS ? "has" : "lacks"} MCP Apps`, async () => {
      const { client, notifications } = await connect(app, capabilities);
      const { tools } = await client.listTools();
      const { resources } = await client.listResources();
      const setPage = tools.find((t) => t.name === "set_page");

      expect(tools.some((t) => t.name === "show_page")).toBe(on);
      expect(resources.some((r) => r.uri === PANEL_URI)).toBe(on);
      expect(setPage?._meta?.ui).toEqual(
        on ? expect.objectContaining({ resourceUri: PANEL_URI }) : undefined,
      );
      expect(notifications.filter((m) => m.endsWith("list_changed"))).toEqual(
        [],
      );
    });
  }
}

test("set_page with the panel returns the page and its modules", async () => {
  const { client } = await connect(undefined, MCP_APPS);
  const reply = await client.callTool({
    name: "set_page",
    arguments: { mdx: "# p\n" },
  });
  const content = reply.structuredContent as {
    page: string;
    modules: string[];
  };
  expect(reply._meta).toMatchObject({ ui: { resourceUri: PANEL_URI } });
  expect(content.page).toMatch(/^[0-9a-z]{12}$/);
  expect(content.modules.length).toBeGreaterThan(0);
  for (const m of content.modules) expect(m.startsWith(BASE)).toBe(true);
});

test("set_page without the panel returns the page URL", async () => {
  const { client } = await connect(undefined, {});
  const reply = await client.callTool({
    name: "set_page",
    arguments: { mdx: "# p\n" },
  });
  const [first] = reply.content as { text: string }[];
  const { id, url } = setReply(first!.text);
  expect(url).toBe(`${BASE}${id}/?token=tok-${id}`);
  expect(reply.structuredContent).toBeUndefined();
});

test("unknown page ids are errors", async () => {
  const { client } = await connect(true, MCP_APPS);
  for (const name of ["show_page", "set_page"]) {
    const reply = await client.callTool({
      name,
      arguments: { page: "nope", mdx: "# p\n" },
    });
    expect(reply.isError).toBe(true);
  }
});

test("panel resource is self-contained HTML allowed to reach the page server", async () => {
  const { client } = await connect(true, MCP_APPS);
  const { contents } = await client.readResource({ uri: PANEL_URI });
  const [html] = contents;
  if (!html || !("text" in html)) throw new Error("panel resource has no text");
  expect(html.mimeType).toBe("text/html;profile=mcp-app");
  expect(html.text).not.toMatch(/<script[^>]+src=/);
  const meta = html._meta as { ui: { csp: Record<string, string[]> } };
  const { resourceDomains, connectDomains } = meta.ui.csp;
  for (const host of ["127.0.0.1", "localhost"]) {
    expect(resourceDomains).toContain(`http://${host}:4321`);
    expect(connectDomains).toContain(`http://${host}:4321`);
    expect(connectDomains).toContain(`ws://${host}:4321`);
  }
}, 30_000);

let cleanup: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanup) fn();
  cleanup = [];
});

function started(): Mcp {
  const dir = tempHome();
  const mcp = spawnMcp(dir);
  cleanup.push(() => {
    mcp.proc.kill();
    stopPageServer(dir);
    rmSync(dir, { recursive: true, force: true });
  });
  return mcp;
}

test("panel modules load cross-origin from the real page server", async () => {
  const mcp = started();
  await mcp.init(MCP_APPS);
  const reply = await mcp.request("tools/call", {
    name: "set_page",
    arguments: { mdx: "# hello panel\n" },
  });
  const { modules } = reply.result?.structuredContent as { modules: string[] };
  for (const url of modules) {
    const res = await fetch(url, { headers: ORIGIN });
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
  }
}, 60_000);

let gateway: Subprocess | undefined;

beforeAll(async () => {
  if (!N6KD) return;
  gateway = Bun.spawn(
    [
      N6KD,
      "-c",
      "CREATE TABLE big AS SELECT i AS id, repeat('x', 40) AS pad FROM range(100000) t(i)",
      "--addr",
      `127.0.0.1:${PORT}`,
    ],
    { stdout: "ignore", stderr: "ignore" },
  );
  for (let i = 0; i < 100; i++) {
    const up = await fetch(`http://127.0.0.1:${PORT}/`).then(
      () => true,
      () => false,
    );
    if (up) return;
    await Bun.sleep(100);
  }
  throw new Error(`n6kd not listening on ${PORT}`);
}, 30_000);

afterAll(() => gateway?.kill());

test.skipIf(!N6KD)(
  "query endpoint runs a page's SQL on server data",
  async () => {
    const mcp = started();
    await mcp.init(MCP_APPS);
    await mcp.call("add_server", {
      name: "gw",
      url: `ws://127.0.0.1:${PORT}/ws`,
    });
    await mcp.call("attach", { server: "gw", catalog: "memory", alias: "db" });
    const set = await mcp.call("set_page", { mdx: "# Big\n" });
    const { id } = setReply(set.text);
    const listed = await mcp.call("list_pages");
    const [{ url: page }] = JSON.parse(listed.text) as { url: string }[];
    const url = new URL(`${QUERY_PREFIX}${id}`, page).href;
    const token = tokenHeader(page);

    const cors = await fetch(url, {
      method: "POST",
      body: "SELECT 1 AS x",
      headers: { ...ORIGIN, ...token },
    });
    expect(cors.headers.get("access-control-allow-origin")).toBe("*");

    const conn = httpConnection(url, token);
    const result = await conn.query("SELECT * FROM db.big ORDER BY id");
    expect(result.toArray()).toHaveLength(100_000);
    await expect(conn.query("SELECT * FROM db.nope")).rejects.toThrow();

    const other = await fetch(new URL(`${QUERY_PREFIX}nope`, page), {
      method: "POST",
      body: "SELECT 1",
      headers: token,
    });
    expect(other.status).toBe(403);
  },
  120_000,
);
