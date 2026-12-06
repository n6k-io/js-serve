import os from "node:os";
import path from "node:path";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Subprocess } from "bun";
import { spawnMcp, type Mcp } from "../mcp-harness";
import { decodeRow } from "./connect";
import type { QueryReply } from "./panel";

const MCP_APPS = {
  extensions: {
    "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] },
  },
};
const N6KD = Bun.which("n6kd");
const PORT = 20_000 + Math.floor(Math.random() * 20_000);
const TOKEN = "panel-test-token";

let cleanup: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanup) fn();
  cleanup = [];
});

function started(): Mcp {
  const mcp = spawnMcp();
  cleanup.push(() => mcp.proc.kill());
  return mcp;
}

async function names(mcp: Mcp): Promise<string[]> {
  const reply = await mcp.request("tools/list", {});
  return reply.result?.tools?.map((t) => t.name) ?? [];
}

async function structured(mcp: Mcp, name: string, args: object) {
  const reply = await mcp.request("tools/call", { name, arguments: args });
  return reply.result?.structuredContent;
}

test("panel tools and resource only for MCP Apps hosts", async () => {
  const plain = started();
  await plain.init();
  expect(await names(plain)).not.toContain("show_page");
  const none = await plain.request("resources/list", {});
  expect(none.result?.resources).toEqual([]);

  const mcp = started();
  await mcp.init(MCP_APPS);
  expect(await names(mcp)).toEqual(
    expect.arrayContaining(["show_page", "get_render", "query"]),
  );
  const listed = await mcp.request("resources/list", {});
  expect(listed.result?.resources?.map((r) => r.uri)).toEqual([
    "ui://n6k-serve/page",
  ]);
  const read = await mcp.request("resources/read", {
    uri: "ui://n6k-serve/page",
  });
  const [html] = read.result?.contents ?? [];
  expect(html?.mimeType).toBe("text/html;profile=mcp-app");
  expect(html?._meta).toEqual({ ui: { preferredDisplayMode: "fullscreen" } });
  expect(html?.text).toContain('<script type="module">');
}, 60_000);

test("show_page and get_render", async () => {
  const mcp = started();
  await mcp.init(MCP_APPS);
  const unknown = await mcp.call("show_page", { page: "nope" });
  expect(unknown.isError).toBe(true);
  await mcp.call("set_page", {
    page: "p",
    mdx: '# hello panel\n\n::Slider[n]{label="N" min=1 max=10 default=5}\n',
  });
  expect(await structured(mcp, "show_page", { page: "p" })).toEqual({
    page: "p",
  });

  const render = await structured(mcp, "get_render", { page: "p" });
  expect(render?.html).toContain("hello panel");
  expect(render?.css).toContain("--");
  expect(render?.aliases).toEqual([]);
  const code = String(render?.module);
  expect(code).not.toContain("duckdb-browser");
  expect(code.length).toBeLessThan(2_000_000);

  const noData = await mcp.call("query", { page: "p", sql: "SELECT 1" });
  expect(noData.isError).toBe(true);
}, 120_000);

test("get_render rebuilds after the page file changes on disk", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "n6k-panel-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "p.mdx");
  writeFileSync(file, "# zqbeforezq\n");
  const mcp = started();
  await mcp.init(MCP_APPS);
  await mcp.call("set_page", { page: "p", path: file });
  const first = await structured(mcp, "get_render", { page: "p" });
  expect(String(first?.module)).toContain("zqbeforezq");

  writeFileSync(file, "# zqafterzq\n");
  let module = "";
  for (let i = 0; i < 50 && !module.includes("zqafterzq"); i++) {
    await Bun.sleep(100);
    const render = await structured(mcp, "get_render", { page: "p" });
    module = String(render?.module);
  }
  expect(module).toContain("zqafterzq");
}, 120_000);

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
      "--api-key",
      TOKEN,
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
  "server data in get_render; query splits large results",
  async () => {
    const mcp = started();
    await mcp.init(MCP_APPS);
    const attached = await mcp.call("set_data", {
      alias: "db",
      url: `ws://127.0.0.1:${PORT}/ws`,
      token: TOKEN,
      catalog: "memory",
    });
    expect(attached.isError).toBe(false);
    await mcp.call("set_page", {
      page: "big",
      mdx: '# Big\n\n<Table query="SELECT id FROM db.big ORDER BY id LIMIT 3" />\n',
    });
    const render = await structured(mcp, "get_render", { page: "big" });
    expect(render?.aliases).toEqual(["db"]);
    expect(render?.state).toBeDefined();

    const sql = "SELECT * FROM db.big ORDER BY id";
    const query = async (cursor?: string): Promise<QueryReply> => {
      const reply = await mcp.call("query", { page: "big", sql, cursor });
      expect(reply.isError).toBe(false);
      return JSON.parse(reply.text, decodeRow);
    };
    let reply = await query();
    expect(reply.fields.map((f) => f.name)).toEqual(["id", "pad"]);
    expect(reply.next).toBeDefined();
    const rows = [...reply.rows];
    while (reply.next) {
      reply = await query(reply.next);
      rows.push(...reply.rows);
    }
    expect(rows).toHaveLength(100_000);
    expect(rows[99_999]?.id).toBe(99_999n);
  },
  120_000,
);
