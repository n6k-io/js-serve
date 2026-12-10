import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Subprocess } from "bun";
import { rmSync } from "node:fs";
import {
  listening,
  setReply,
  settled,
  spawnMcp,
  stopPageServer,
  tempHome,
  type Mcp,
  tokenHeader,
} from "../harness";
import { QUERY_PREFIX, httpConnection } from "../../data/query-wire";
import {
  FAKE_BASE as BASE,
  MCP_APPS,
  fakePages,
  mcpClient,
} from "../../test-kit";

const PANEL_URI = "ui://n6k-serve/page";
const ORIGIN = { Origin: "https://abc.claudemcpcontent.com" };
const N6KD = Bun.which("n6kd");
const PORT = 20_000 + Math.floor(Math.random() * 20_000);

const connect = (app: boolean | undefined, capabilities: object) =>
  mcpClient(fakePages(), { app, capabilities });

for (const app of [undefined, true, false]) {
  for (const capabilities of [MCP_APPS, {}]) {
    const on = app ?? capabilities === MCP_APPS;
    test(`panel ${on ? "on" : "off"}: app=${app}, client ${capabilities === MCP_APPS ? "has" : "lacks"} MCP Apps`, async () => {
      const { client, notifications } = await connect(app, capabilities);
      const { tools } = await client.listTools();
      const { resources } = await client.listResources();
      const setPage = tools.find((t) => t.name === "set_page");
      const updatePage = tools.find((t) => t.name === "update_page");

      expect(tools.some((t) => t.name === "show_page")).toBe(on);
      expect(resources.some((r) => r.uri === PANEL_URI)).toBe(on);
      expect(setPage?._meta?.ui).toBeUndefined();
      expect(updatePage?._meta?.ui).toBeUndefined();
      expect(setPage?.description).toContain(on ? "show_page" : "URL");
      expect(notifications.filter((m) => m.endsWith("list_changed"))).toEqual(
        [],
      );
    });
  }
}

test("set_page with the panel leaves showing it to show_page", async () => {
  const { client } = await connect(undefined, MCP_APPS);
  const set = await client.callTool({
    name: "set_page",
    arguments: { mdx: "# p\n" },
  });
  expect(set.structuredContent).toBeUndefined();
  expect(set._meta).toBeUndefined();
  const [first] = set.content as { text: string }[];
  const id = /^id: (\S+)/.exec(first!.text)?.[1];
  const reply = await client.callTool({
    name: "show_page",
    arguments: { page: id },
  });
  const content = reply.structuredContent as { page: string; client: string };
  expect(reply._meta).toMatchObject({ ui: { resourceUri: PANEL_URI } });
  expect(content.page).toBe(id!);
  expect(content.client.startsWith(BASE)).toBe(true);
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
  for (const name of ["show_page", "set_page", "get_page", "update_page"]) {
    const reply = await client.callTool({
      name,
      arguments: {
        page: "nope",
        mdx: "# p\n",
        edits: [{ old_text: "p", new_text: "q" }],
      },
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

test("the panel client and what it imports load cross-origin from the real page server", async () => {
  const mcp = started();
  await mcp.init(MCP_APPS);
  await settled(mcp, "list_pages");
  const set = await mcp.request("tools/call", {
    name: "set_page",
    arguments: { mdx: "# hello panel\n" },
  });
  const page = /^id: (\S+)/.exec(set.result?.content?.[0]?.text ?? "")?.[1];
  const reply = await mcp.request("tools/call", {
    name: "show_page",
    arguments: { page },
  });
  const { client } = reply.result?.structuredContent as { client: string };
  const start = await fetch(client, { headers: ORIGIN });
  expect(start.status).toBe(200);
  expect(start.headers.get("access-control-allow-origin")).toBe("*");
  const imported = /from "([^"]+)"/.exec(await start.text())?.[1];
  expect(imported).toBeDefined();
  const built = await fetch(new URL(imported!, client), { headers: ORIGIN });
  expect(built.status).toBe(200);
  expect(built.headers.get("access-control-allow-origin")).toBe("*");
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
  await listening(`http://127.0.0.1:${PORT}/`);
}, 30_000);

afterAll(() => gateway?.kill());

test.skipIf(!N6KD)(
  "query endpoint runs a page's SQL on server data",
  async () => {
    const mcp = started();
    await mcp.init(MCP_APPS);
    await settled(mcp, "add_server", {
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
