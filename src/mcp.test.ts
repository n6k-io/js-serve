import path from "node:path";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { afterEach, expect, test } from "bun:test";
import {
  GRACE_MS,
  configFile,
  lockFile,
  pageServerPid,
  pagesDir,
  serverStatus,
  setReply,
  settled,
  spawnMcp,
  stopPageServer,
  tempHome,
  type Mcp,
} from "./mcp-harness";
import { PAGE_PREFIX } from "./request";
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

// A URL a tool returned, without its token, and the token as a request header.
function split(url: string | URL): [URL, Record<string, string>] {
  const bare = new URL(url);
  const token = bare.searchParams.get("token");
  bare.searchParams.delete("token");
  return [bare, token === null ? {} : { "x-n6k-token": token }];
}

const bare = (url: string) => split(url)[0].href;

async function status(url: string | URL): Promise<number> {
  const [at, headers] = split(url);
  const res = await fetch(at, { headers, redirect: "manual" });
  return res.status;
}

async function body(url: string | URL): Promise<string> {
  const [at, headers] = split(url);
  const res = await fetch(at, { headers });
  return res.text();
}

const keyOf = (pageUrl: string) => new URL(pageUrl).pathname.split("/", 2)[1]!;

function entry(pageUrl: string): Promise<string> {
  return body(new URL(entryUrl(keyOf(pageUrl)), pageUrl));
}

// The page as data, read with the URL's page token.
function pageJson(pageUrl: string): Promise<string> {
  const [at, headers] = split(pageUrl);
  return fetch(new URL(PAGE_PREFIX + keyOf(pageUrl), at), { headers }).then(
    (r) => r.text(),
  );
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
    "add_server",
    "attach",
    "check_page",
    "describe_component",
    "execute",
    "list_catalogs",
    "list_pages",
    "list_servers",
    "query",
    "remove_page",
    "remove_server",
    "restart_server",
    "search_components",
    "set_page",
    "sign_in",
  ]);

  const set = await mcp.call("set_page", { mdx: "# one" });
  expect(set.isError).toBe(false);
  const { id: p, url } = setReply(set.text);
  expect(p).toMatch(/^[0-9a-z]{12}$/);
  expect(url).toMatch(new RegExp(String.raw`^http://.*/${p}/\?token=`));
  expect(await status(url)).toBe(200);
  expect(await status(bare(url))).toBe(403);
  const [jsonUrl] = split(new URL(PAGE_PREFIX + p, url));
  expect(await status(jsonUrl)).toBe(403);
  const entryCode = await entry(url);
  expect(entryCode).not.toContain("one");
  const client = /"([^"]+page-client\.tsx)"/.exec(entryCode)?.[1];
  expect(client).toBeDefined();
  const clientCode = await body(new URL(client!, url));
  const deps = [
    ...clientCode.matchAll(/"(\/node_modules\/\.vite\/deps\/[^"]+)"/g),
  ].map((m) => m[1]!);
  expect(deps.length).toBeGreaterThan(0);
  for (const dep of deps) expect(await status(new URL(dep, url))).toBe(200);
  expect(await pageJson(url)).toContain("one");
  const stored = path.join(pagesDir(dir), `${p}.mdx`);
  expect(readFileSync(stored, "utf8")).toBe("# one");

  const replaced = await mcp.call("set_page", {
    page: p,
    mdx: "---\ntitle: Weekly two\n---\n# two",
  });
  const again = setReply(replaced.text);
  expect([again.id, bare(again.url)]).toEqual([p, bare(url)]);
  expect(await pageJson(url)).toContain("two");
  const html = await body(url);
  expect(html).toContain("<title>Weekly two</title>");
  expect(html).toMatch(/aria-current="page"[^>]*>Weekly two</);
  const unknownPage = await mcp.call("set_page", { page: "nope", mdx: "# x" });
  expect(unknownPage.isError).toBe(true);
  expect(unknownPage.text).toContain("no page nope");

  const misformatted = await mcp.call("set_page", {
    mdx: '<MetricBase label="x" value={0.5} valueFormat="percent-bad-format" />',
  });
  expect(misformatted.isError).toBe(false);
  const misId = setReply(misformatted.text).id;
  expect(misformatted.text).toContain(
    `Errors (fix and set_page again; for stack traces call check_page("${misId}", <timeout_ms>)):`,
  );
  expect(misformatted.text).toContain(
    "- MetricBase: invalid format: percent-bad-format",
  );
  const checked = await mcp.call("check_page", {
    page: misId,
    timeout_ms: 2000,
  });
  expect(checked.isError).toBe(false);
  expect(checked.text).toStartWith(`Checked ${misId}: MDX builds`);
  expect(checked.text).toContain("Component stack:");
  const short = await mcp.call("check_page", {
    page: misId,
    timeout_ms: 2000,
    stacks: false,
  });
  expect(short.text).not.toContain("Component stack:");
  const missing = await mcp.call("check_page", {
    page: "nope",
    timeout_ms: 10,
  });
  expect(missing.isError).toBe(true);
  await mcp.call("remove_page", { page: misId });

  const broken = await mcp.call("set_page", { mdx: "<Nope" });
  expect(broken.isError).toBe(true);
  const bad = setReply(broken.text).id;
  expect(bad).toMatch(/^[0-9a-z]{12}$/);
  expect(await failed("set_page", { path: "/x.mdx" })).toBe(true);
  const imported = await mcp.call("set_page", {
    mdx: 'import fs from "node:fs";\n\n# x\n',
  });
  expect(imported.isError).toBe(true);
  expect(imported.text).toContain("import is not allowed");
  await mcp.call("remove_page", { page: setReply(imported.text).id });

  await Bun.write(
    configFile(dir),
    "servers:\n  one:\n    url: ws://127.0.0.1:1/ws\naliases:\n  db:\n    server: one\n    catalog: memory\n",
  );
  const attached = await mcp.call("set_page", { mdx: "# d\n" });
  expect(attached.isError).toBe(false);
  const { id: d, url: dUrl } = setReply(attached.text);
  const dJson = await pageJson(dUrl);
  expect(dJson).toContain('"aliases":["db"]');
  expect(dJson).not.toContain("ws://127.0.0.1");
  expect(
    await failed("set_page", {
      mdx: "---\nattach:\n  db: ws://x/ws\n---\n# e\n",
    }),
  ).toBe(true);

  const listed = await mcp.call("list_pages");
  const pages = JSON.parse(listed.text) as {
    page: string;
    title: string;
    url: string;
  }[];
  expect(pages.map((x) => x.page).toSorted()).toEqual([bad, d, p].toSorted());
  const listedP = pages.find((x) => x.page === p)!;
  expect({ ...listedP, url: bare(listedP.url) }).toEqual({
    page: p,
    title: "Weekly two",
    url: bare(url),
  });

  expect(await failed("remove_page", { page: p })).toBe(false);
  expect(await status(url)).toBe(404);
  expect(existsSync(stored)).toBe(false);
  expect(await failed("remove_page", { page: p })).toBe(true);

  for (const line of mcp.lines) expect(() => JSON.parse(line)).not.toThrow();
  mcp.proc.stdin.end();
  expect(await mcp.proc.exited).toBe(0);
}, 90_000);

test("every mcp process shares one page server; pages outlive it", async () => {
  const dir = home();
  const [a, b] = [started(dir), started(dir)];
  await Promise.all([a.init(), b.init()]);
  await Promise.all([settled(a, "list_pages"), settled(b, "list_pages")]);
  const pid = pageServerPid(dir);
  expect(pid).toBeDefined();
  expect(await serverStatus(dir)).toMatch(/^clients +2$/m);

  const set = await a.call("set_page", { mdx: "# shared" });
  const shared = setReply(set.text);
  const fromB = await b.call("list_pages");
  const listed = JSON.parse(fromB.text) as {
    page: string;
    title: string;
    url: string;
  }[];
  expect(listed.map((x) => ({ ...x, url: bare(x.url) }))).toEqual([
    { page: shared.id, title: shared.id, url: bare(shared.url) },
  ]);

  const lock = JSON.parse(readFileSync(lockFile(dir), "utf8")) as {
    url: string;
  };
  const control = new URL("/_n6k/control/pages", lock.url);
  expect(await status(control)).toBe(403);

  a.proc.kill();
  await a.proc.exited;
  expect(await exited(pid!, GRACE_MS * 3)).toBe(false);
  b.proc.kill();
  await b.proc.exited;
  expect(await exited(pid!, GRACE_MS * 10 + 5000)).toBe(true);
  expect(existsSync(lockFile(dir))).toBe(false);

  const again = started(dir);
  await again.init();
  const after = await settled(again, "list_pages");
  expect(pageServerPid(dir)).not.toBe(pid);
  const relisted = JSON.parse(after.text) as { page: string; url: string }[];
  expect(relisted.map((x) => x.page)).toEqual([shared.id]);
  expect(await pageJson(relisted[0]!.url)).toContain("shared");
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
    mdx: '::Slider[n]{label="N" min=1 max=10 default=5}\n\nValue {n}\n',
  });
  expect(leaf.isError).toBe(false);
  expect(await pageJson(setReply(leaf.text).url)).toContain("Controls");

  const container = await mcp.call("set_page", {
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
  const reply = await mcp.call("set_page", { mdx: "# p" });
  const { url } = setReply(reply.text);
  expect(await status(new URL(`/@fs${dir}/secret.txt`, url))).not.toBe(200);
}, 60_000);
