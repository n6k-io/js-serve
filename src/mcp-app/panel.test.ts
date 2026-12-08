import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Subprocess } from "bun";
import { rmSync } from "node:fs";
import {
  setReply,
  spawnMcp,
  stopPageServer,
  tempHome,
  type Mcp,
  tokenHeader,
} from "../mcp-harness";
import { QUERY_PREFIX, httpConnection } from "../query-wire";

const MCP_APPS = {
  extensions: {
    "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] },
  },
};
const ORIGIN = { Origin: "https://abc.claudemcpcontent.com" };
const N6KD = Bun.which("n6kd");
const PORT = 20_000 + Math.floor(Math.random() * 20_000);

let cleanup: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanup) fn();
  cleanup = [];
});

function home(): string {
  const dir = tempHome();
  cleanup.push(() => {
    stopPageServer(dir);
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

function started(dir = home(), args: string[] = []): Mcp {
  const mcp = spawnMcp(dir, args);
  cleanup.push(() => mcp.proc.kill());
  return mcp;
}

async function structured(mcp: Mcp, name: string, args: object) {
  const reply = await mcp.request("tools/call", { name, arguments: args });
  return reply.result?.structuredContent;
}

async function panelHtml(mcp: Mcp) {
  const read = await mcp.request("resources/read", {
    uri: "ui://n6k-serve/page",
  });
  const [html] = read.result?.contents ?? [];
  return html;
}

async function listing(mcp: Mcp) {
  const tools = await mcp.request("tools/list", {});
  const resources = await mcp.request("resources/list", {});
  const setPage = tools.result?.tools?.find((t) => t.name === "set_page");
  return {
    names: tools.result?.tools?.map((t) => t.name) ?? [],
    uris: resources.result?.resources?.map((r) => r.uri) ?? [],
    setPage,
  };
}

const listChanged = (mcp: Mcp) =>
  mcp.lines.some((line) => line.includes("list_changed"));

for (const [args, capabilities, on] of [
  [[], MCP_APPS, true],
  [[], {}, false],
  [["--app"], {}, true],
  [["--no-app"], MCP_APPS, false],
] as const) {
  test(`panel is ${on ? "listed" : "absent"} with [${args.join(" ")}] and ${capabilities === MCP_APPS ? "MCP Apps" : "no"} client support`, async () => {
    const mcp = started(home(), [...args]);
    await mcp.init(capabilities);
    const { names, uris, setPage } = await listing(mcp);
    if (on) {
      expect(names).toContain("show_page");
      expect(uris).toEqual(["ui://n6k-serve/page"]);
      expect(setPage?._meta).toMatchObject({
        ui: { resourceUri: "ui://n6k-serve/page" },
      });
      expect(setPage?.description).toContain("side panel");
    } else {
      expect(names).not.toContain("show_page");
      expect(uris).toEqual([]);
      expect(setPage?._meta).toBeUndefined();
      expect(setPage?.description).not.toContain("side panel");
      const set = await mcp.call("set_page", { mdx: "# p\n" });
      const { id, url } = setReply(set.text);
      expect(url).toMatch(new RegExp(String.raw`^http://.*/${id}/\?token=`));
    }
    expect(listChanged(mcp)).toBe(false);
  }, 60_000);
}

test("set_page returns the URL as text only without a panel", async () => {
  const plain = started();
  await plain.init();
  const plainSet = await plain.call("set_page", { mdx: "# p\n" });
  const plainPage = setReply(plainSet.text);
  expect(plainPage.url).toMatch(
    new RegExp(String.raw`^http://.*/${plainPage.id}/\?token=`),
  );

  const mcp = started();
  await mcp.init(MCP_APPS);
  const reply = await mcp.request("tools/call", {
    name: "set_page",
    arguments: { mdx: "# p\n" },
  });
  const text = reply.result?.content?.[0]?.text ?? "";
  expect(text).toMatch(/^id: [0-9a-z]{12}\nChecked: MDX builds/);
  const id = setReply(text).id;
  expect(reply.result?.structuredContent).toMatchObject({
    page: id,
    status: "shown in the side panel",
    url: expect.stringMatching(new RegExp(`^http://.*/${id}/$`)),
  });
  expect(reply.result?._meta).toEqual({
    ui: { resourceUri: "ui://n6k-serve/page" },
  });
}, 60_000);

test("panel HTML is self-contained and the same from every mcp process", async () => {
  const dir = home();
  const mcp = started(dir);
  const other = started(dir);
  await Promise.all([mcp.init(MCP_APPS), other.init(MCP_APPS)]);
  const html = await panelHtml(mcp);
  expect(await panelHtml(other)).toEqual(html);
  expect(html?.mimeType).toBe("text/html;profile=mcp-app");
  const text = html?.text ?? "";
  expect(text).not.toMatch(/<script[^>]+src=/);
  expect(text).toContain("ui/initialize");

  const unknown = await mcp.call("show_page", { page: "nope" });
  expect(unknown.isError).toBe(true);
  const reply = await mcp.call("set_page", { mdx: "# hello panel\n" });
  const { id } = setReply(reply.text);
  const shown = await structured(mcp, "show_page", { page: id });
  expect(shown?.page).toBe(id);
  const [preamble, entry] = shown?.modules as string[];
  const { port } = new URL(entry!);
  expect(html?._meta).toEqual({
    ui: {
      preferredDisplayMode: "fullscreen",
      csp: {
        resourceDomains: [
          `http://127.0.0.1:${port}`,
          `http://localhost:${port}`,
        ],
        connectDomains: [
          `http://127.0.0.1:${port}`,
          `http://localhost:${port}`,
          `ws://127.0.0.1:${port}`,
          `ws://localhost:${port}`,
        ],
      },
    },
  });

  const pre = await fetch(preamble!, { headers: ORIGIN });
  expect(pre.headers.get("access-control-allow-origin")).toBe("*");
  const refreshUrl = /import "([^"]*plugin-react\/preamble)"/.exec(
    await pre.text(),
  )?.[1];
  const refresh = await fetch(new URL(refreshUrl!, preamble));
  expect(await refresh.text()).toContain("injectIntoGlobalHook(window)");

  const loaded = await fetch(entry!, { headers: ORIGIN });
  expect(loaded.status).toBe(200);
  expect(loaded.headers.get("access-control-allow-origin")).toBe("*");
  expect(await loaded.text()).toContain("page-client.tsx");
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
    const added = await mcp.call("add_server", {
      name: "gw",
      url: `ws://127.0.0.1:${PORT}/ws`,
    });
    expect(added.text).toContain("Added gw");
    const aliased = await mcp.call("attach", {
      server: "gw",
      catalog: "memory",
      alias: "db",
    });
    expect(aliased.text).toContain("db.main.big: id BIGINT, pad VARCHAR");
    const attached = await mcp.call("set_page", { mdx: "# Big\n" });
    expect(attached.isError).toBe(false);
    const { id: big } = setReply(attached.text);
    const listed = await mcp.call("list_pages");
    const [{ url: page }] = JSON.parse(listed.text) as { url: string }[];
    const url = new URL(`${QUERY_PREFIX}${big}`, page).href;

    const token = tokenHeader(page);
    const cors = await fetch(url, {
      method: "POST",
      body: "SELECT 1 AS x",
      headers: { ...ORIGIN, ...token },
    });
    expect(cors.headers.get("access-control-allow-origin")).toBe("*");

    const conn = httpConnection(url, token);
    const result = await conn.query("SELECT * FROM db.big ORDER BY id");
    expect(result.schema.fields.map((f) => f.name)).toEqual(["id", "pad"]);
    const records = result.toArray();
    const rows = records.map((r) => r.toJSON());
    expect(rows).toHaveLength(100_000);
    expect(rows[99_999]?.id).toBe(99_999n);

    expect(conn.query("SELECT * FROM db.nope")).rejects.toThrow();
    const other = await fetch(new URL(`${QUERY_PREFIX}nope`, page), {
      method: "POST",
      body: "SELECT 1",
      headers: token,
    });
    expect(other.status).toBe(403);
  },
  120_000,
);
