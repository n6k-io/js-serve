import path from "node:path";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { afterEach, expect, test } from "bun:test";
import {
  GRACE_MS,
  pageServerPid,
  spawnMcp,
  stopPageServer,
  tempHome,
  type Mcp,
} from "./mcp-harness";
import { entryUrl } from "./vite-plugin";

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

function started(dir: string): Mcp {
  const mcp = spawnMcp(dir);
  cleanup.push(() => mcp.proc.kill());
  return mcp;
}

async function status(url: string | URL): Promise<number> {
  const res = await fetch(url);
  return res.status;
}

async function body(url: string | URL): Promise<string> {
  const res = await fetch(url);
  return res.text();
}

function entry(pageUrl: string): Promise<string> {
  const key = new URL(pageUrl).pathname.split("/", 2)[1]!;
  return body(new URL(entryUrl(key), pageUrl));
}

async function compiled(pageUrl: string): Promise<string> {
  const mdx = /import Page from "([^"]+\.mdx[^"]*)"/.exec(
    await entry(pageUrl),
  )?.[1];
  expect(mdx).toBeDefined();
  return body(new URL(mdx!, pageUrl));
}

async function exited(pid: number, ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(50)) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
  }
  return false;
}

test("mcp adds, stores and removes pages", async () => {
  const dir = home();
  const mcp = started(dir);
  await mcp.init();
  const failed = async (name: string, args: object) => {
    const reply = await mcp.call(name, args);
    return reply.isError;
  };

  const tools = await mcp.request("tools/list", {});
  expect(tools.result?.tools?.map((t) => t.name).toSorted()).toEqual([
    "describe_component",
    "list_pages",
    "remove_page",
    "search_components",
    "set_page",
    "show_page",
  ]);

  const set = await mcp.call("set_page", { page: "p", mdx: "# one" });
  expect(set.isError).toBe(false);
  const url = set.text;
  expect(url).toMatch(/^http:\/\/.*\/p\/$/);
  expect(await status(url)).toBe(200);
  const entryCode = await entry(url);
  const deps = [
    ...entryCode.matchAll(/"(\/node_modules\/\.vite\/deps\/[^"]+)"/g),
  ].map((m) => m[1]!);
  expect(deps.length).toBeGreaterThan(0);
  for (const dep of deps) expect(await status(new URL(dep, url))).toBe(200);
  expect(await compiled(url)).toContain("one");
  const stored = path.join(dir, ".n6k", "pages", "p.mdx");
  expect(readFileSync(stored, "utf8")).toBe("# one");

  await mcp.call("set_page", { page: "p", mdx: "# two" });
  expect(await compiled(url)).toContain("two");

  const broken = await mcp.call("set_page", { page: "bad", mdx: "<Nope" });
  expect(broken.isError).toBe(true);
  expect(broken.text).not.toBe("");
  expect(await failed("set_page", { page: "a/b", mdx: "# x" })).toBe(true);
  expect(await failed("set_page", { page: "x", path: "/x.mdx" })).toBe(true);

  const attached = await mcp.call("set_page", {
    page: "d",
    mdx: "# d\n",
    attach: {
      db: "ws://127.0.0.1:1/ws",
      foo: { path: "n6k://127.0.0.1:2", catalog: "bar" },
    },
  });
  expect(attached.isError).toBe(false);
  const front = readFileSync(path.join(dir, ".n6k", "pages", "d.mdx"), "utf8");
  expect(front).toMatch(/^---\nattach:/);
  expect(front).toContain("ws://127.0.0.1:1/ws");
  const dEntry = await entry(attached.text);
  expect(dEntry).toContain('"db":"ws://127.0.0.1:1/ws"');
  expect(dEntry).toContain('"foo":"ws://127.0.0.1:2/ws"');
  expect(dEntry).toContain('"foo":"bar"');
  expect(
    await failed("set_page", {
      page: "e",
      mdx: "---\nattach:\n  db: ws://x/ws\n---\n# e\n",
      attach: { db: "ws://y/ws" },
    }),
  ).toBe(true);
  expect(
    await failed("set_page", {
      page: "e",
      mdx: "# e",
      attach: { db: "http://x" },
    }),
  ).toBe(true);

  const listed = await mcp.call("list_pages");
  const pages = JSON.parse(listed.text) as { page: string; url: string }[];
  expect(pages.map((p) => p.page).toSorted()).toEqual(["bad", "d", "p"]);
  expect(pages.find((p) => p.page === "p")?.url).toBe(url);

  expect(await failed("remove_page", { page: "p" })).toBe(false);
  expect(await status(url)).toBe(404);
  expect(existsSync(stored)).toBe(false);
  expect(await failed("remove_page", { page: "p" })).toBe(true);

  for (const line of mcp.lines) expect(() => JSON.parse(line)).not.toThrow();
  mcp.proc.stdin.end();
  expect(await mcp.proc.exited).toBe(0);
}, 90_000);

test("every mcp process shares one page server; pages outlive it", async () => {
  const dir = home();
  const [a, b] = [started(dir), started(dir)];
  await Promise.all([a.init(), b.init()]);
  const pid = pageServerPid(dir);
  expect(pid).toBeDefined();

  const set = await a.call("set_page", { page: "shared", mdx: "# shared" });
  const fromB = await b.call("list_pages");
  expect(JSON.parse(fromB.text)).toEqual([{ page: "shared", url: set.text }]);

  const lock = JSON.parse(
    readFileSync(path.join(dir, ".n6k-ui", "server.lock"), "utf8"),
  ) as { url: string };
  const control = new URL("/_n6k/control/pages", lock.url);
  expect(await status(control)).toBe(403);

  a.proc.kill();
  await a.proc.exited;
  expect(await exited(pid!, GRACE_MS * 3)).toBe(false);
  b.proc.kill();
  await b.proc.exited;
  expect(await exited(pid!, GRACE_MS * 10 + 5000)).toBe(true);
  expect(existsSync(path.join(dir, ".n6k-ui", "server.lock"))).toBe(false);

  const again = started(dir);
  await again.init();
  expect(pageServerPid(dir)).not.toBe(pid);
  const after = await again.call("list_pages");
  const relisted = JSON.parse(after.text) as { page: string; url: string }[];
  expect(relisted.map((p) => p.page)).toEqual(["shared"]);
  expect(await compiled(relisted[0]!.url)).toContain("shared");
}, 120_000);

test("mcp documents components and renders controls", async () => {
  const mcp = started(home());
  const init = await mcp.init();
  expect(init.result?.instructions).toContain("::Slider");

  const search = async (query?: string) => {
    const reply = await mcp.call("search_components", { query });
    return JSON.parse(reply.text) as { name: string; kind: string }[];
  };
  expect(await search()).toHaveLength(52);
  const charts = await search("chart");
  expect(charts.map((c) => c.name)).toContain("BarChart");

  const slider = await mcp.call("describe_component", { name: "Slider" });
  const doc = JSON.parse(slider.text) as {
    kind: string;
    props: Record<string, unknown>;
  };
  expect(doc.kind).toBe("control");
  expect(Object.keys(doc.props)).toEqual(
    expect.arrayContaining(["min", "max"]),
  );
  const unknown = await mcp.call("describe_component", { name: "Bar" });
  expect(unknown.isError).toBe(true);
  expect(unknown.text).toContain("BarChart");

  const leaf = await mcp.call("set_page", {
    page: "leaf",
    mdx: '::Slider[n]{label="N" min=1 max=10 default=5}\n\nValue {n}\n',
  });
  expect(leaf.isError).toBe(false);
  expect(await compiled(leaf.text)).toContain("Controls");

  const container = await mcp.call("set_page", {
    page: "container",
    mdx: [
      ':::Select[month]{default="a"}',
      "<SelectTrigger><SelectValue /></SelectTrigger>",
      '<SelectContent><SelectItem value="a">A</SelectItem></SelectContent>',
      ":::",
      "",
    ].join("\n"),
  });
  expect(container.isError).toBe(false);
}, 90_000);

test("the page server does not serve other files under HOME", async () => {
  const dir = home();
  writeFileSync(path.join(dir, "secret.txt"), "do not serve");
  const mcp = started(dir);
  await mcp.init();
  const { text: url } = await mcp.call("set_page", { page: "p", mdx: "# p" });
  expect(await status(new URL(`/@fs${dir}/secret.txt`, url))).not.toBe(200);
}, 60_000);
