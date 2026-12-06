import path from "node:path";
import os from "node:os";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { afterEach, expect, test } from "bun:test";
import { spawnMcp } from "./mcp-harness";
import { entryUrl } from "./vite-plugin";

let cleanup: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanup) fn();
  cleanup = [];
});

function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "n6k-serve-test-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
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

test("mcp serves inline and path pages", async () => {
  const mcp = spawnMcp();
  cleanup.push(() => mcp.proc.kill());
  await mcp.init();
  const failed = async (name: string, args: object) => {
    const reply = await mcp.call(name, args);
    return reply.isError;
  };

  const tools = await mcp.request("tools/list", {});
  expect(tools.result?.tools?.map((t) => t.name).toSorted()).toEqual([
    "describe_component",
    "list_pages",
    "remove_data",
    "remove_page",
    "search_components",
    "set_data",
    "set_page",
    "start_server",
  ]);

  expect(await mcp.call("set_page", { page: "p", mdx: "# one" })).toEqual({
    text: "set p",
    isError: false,
  });
  const before = await mcp.call("list_pages");
  expect(JSON.parse(before.text)).toEqual([
    { page: "p", file: expect.stringMatching(/p\.mdx$/) },
  ]);

  const base = await mcp.call("start_server");
  expect(base.text).toMatch(/^http:\/\/.*\/$/);
  expect(await mcp.call("start_server")).toEqual(base);
  const url = new URL("p/", base.text).href;
  expect(await status(url)).toBe(200);
  const entryCode = await entry(url);
  const deps = [
    ...entryCode.matchAll(/"(\/node_modules\/\.vite\/deps\/[^"]+)"/g),
  ].map((m) => m[1]!);
  expect(deps.length).toBeGreaterThan(0);
  for (const dep of deps) expect(await status(new URL(dep, url))).toBe(200);
  expect(await compiled(url)).toContain("one");

  await mcp.call("set_page", { page: "p", mdx: "# two" });
  expect(await compiled(url)).toContain("two");

  const broken = await mcp.call("set_page", { page: "bad", mdx: "<Nope" });
  expect(broken.isError).toBe(true);
  expect(broken.text).not.toBe("");

  expect(
    await failed("set_page", { page: "x", mdx: "# x", path: "/x.mdx" }),
  ).toBe(true);
  expect(await failed("set_page", { page: "x", path: "rel.mdx" })).toBe(true);
  expect(await failed("set_page", { page: "a/b", mdx: "# x" })).toBe(true);

  const file = path.join(tempDir(), "f.mdx");
  writeFileSync(file, "# from file");
  expect(await mcp.call("set_page", { page: "f", path: file })).toEqual({
    text: "set f",
    isError: false,
  });

  const listed = await mcp.call("list_pages");
  const pages = JSON.parse(listed.text) as { page: string; url: string }[];
  expect(pages.map((p) => p.page).toSorted()).toEqual(["bad", "f", "p"]);
  expect(pages.find((p) => p.page === "f")?.url).toBe(
    new URL("f/", base.text).href,
  );

  expect(await entry(url)).not.toContain("tok-secret");
  expect(
    await failed("set_data", { alias: "1x", url: "ws://x", token: "t" }),
  ).toBe(true);
  expect(
    await failed("set_data", { alias: "db", url: "http://x", token: "t" }),
  ).toBe(true);
  expect(
    await failed("set_data", {
      alias: "db",
      url: "ws://127.0.0.1:1/ws",
      token: "tok-secret",
    }),
  ).toBe(false);
  expect(await entry(url)).toContain("tok-secret");
  expect(await entry(url)).toContain("ws://127.0.0.1:1/ws");
  expect(
    await failed("set_data", {
      alias: "foo",
      url: "n6k://127.0.0.1:2",
      token: "",
      catalog: "bar",
    }),
  ).toBe(false);
  expect(await entry(url)).toContain('"foo":"ws://127.0.0.1:2/ws"');
  expect(await entry(url)).toContain('"foo":"bar"');
  expect(
    await failed("set_data", {
      alias: "foo",
      url: "n6k://x",
      token: "",
      catalog: "1x",
    }),
  ).toBe(true);
  expect(await failed("remove_data", { alias: "foo" })).toBe(false);
  expect(await failed("remove_data", { alias: "db" })).toBe(false);
  expect(await entry(url)).not.toContain("tok-secret");
  expect(await entry(url)).not.toContain("ws://127.0.0.1:1/ws");
  expect(await failed("remove_data", { alias: "db" })).toBe(true);

  expect(await failed("remove_page", { page: "p" })).toBe(false);
  expect(await status(url)).toBe(404);
  expect(await failed("remove_page", { page: "p" })).toBe(true);

  for (const line of mcp.lines) expect(() => JSON.parse(line)).not.toThrow();

  mcp.proc.stdin.end();
  expect(await mcp.proc.exited).toBe(0);
}, 60_000);

test("mcp documents components and renders controls", async () => {
  const mcp = spawnMcp();
  cleanup.push(() => mcp.proc.kill());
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
  const { text: base } = await mcp.call("start_server");
  expect(await compiled(new URL("leaf/", base).href)).toContain("Controls");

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
}, 60_000);

test("mcp page lifecycle: re-added keys, fs access, nested errors", async () => {
  const mcp = spawnMcp();
  cleanup.push(() => mcp.proc.kill());
  await mcp.init();
  const failed = async (page: string, file: string) => {
    const reply = await mcp.call("set_page", { page, path: file });
    return reply.isError;
  };
  const dir = realpathSync(tempDir());
  const a = path.join(dir, "a.mdx");
  const b = path.join(dir, "b.mdx");
  writeFileSync(a, "# from a");
  writeFileSync(b, "# from b");
  writeFileSync(path.join(dir, "secret.txt"), "do not serve");

  await mcp.call("set_page", { page: "p", path: a });
  const started = await mcp.call("start_server");
  const url = new URL("p/", started.text).href;
  expect(await compiled(url)).toContain("from a");
  expect(await mcp.call("remove_page", { page: "p" })).toEqual({
    text: "removed p",
    isError: false,
  });
  await mcp.call("set_page", { page: "p", path: b });
  expect(await compiled(url)).toContain("from b");

  expect(await status(new URL(`/@fs${dir}/secret.txt`, url))).not.toBe(200);

  const broken = path.join(dir, "Broken.tsx");
  writeFileSync(broken, "export default function Broken() { return <div>; }");
  const nested = path.join(dir, "nested.mdx");
  writeFileSync(nested, `import Broken from "./Broken.tsx";\n\n<Broken />\n`);
  expect(await failed("n", nested)).toBe(true);

  writeFileSync(broken, 'import x from "./missing.tsx";\nexport default x;');
  expect(await failed("m", nested)).toBe(true);
}, 60_000);
