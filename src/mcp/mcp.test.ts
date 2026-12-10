import { readFileSync, rmSync } from "node:fs";
import { afterEach, expect, test } from "bun:test";
import { INSTRUCTIONS } from "./instructions";
import {
  GRACE_MS,
  lockFile,
  pageServerPid,
  rootHeader,
  setReply,
  settled,
  spawnMcp,
  stopPageServer,
  tempHome,
  tokenHeader,
  type Mcp,
} from "./harness";
import { PagesError } from "../page-server/pages";
import { PAGE_PREFIX, TOKEN_PARAM } from "../request";
import type { RenderCheck } from "../render/ssr";
import { fakePages, mcpClient, textOf } from "../test-kit";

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

function withToken(url: string | URL, from = url): [URL, RequestInit] {
  const bare = new URL(url);
  bare.searchParams.delete(TOKEN_PARAM);
  return [bare, { headers: tokenHeader(String(from)), redirect: "manual" }];
}

const status = (url: string) => fetch(...withToken(url)).then((r) => r.status);

async function pageIds(mcp: Mcp): Promise<string[]> {
  const { text } = await mcp.call("list_pages");
  return (JSON.parse(text) as { page: string }[]).map((x) => x.page);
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

test("mcp serves, lists and removes a page over stdio", async () => {
  const mcp = started(home());
  await mcp.init();
  const set = await settled(mcp, "set_page", { mdx: "# one" });
  expect(set.isError).toBe(false);
  const { id, url } = setReply(set.text);
  expect(await status(url)).toBe(200);
  expect(await pageIds(mcp)).toContain(id);

  const removed = await mcp.call("remove_page", { page: id });
  expect(removed.isError).toBe(false);
  expect(await status(url)).toBe(404);

  for (const line of mcp.lines) expect(() => JSON.parse(line)).not.toThrow();
  mcp.proc.stdin.end();
  expect(await mcp.proc.exited).toBe(0);
}, 90_000);

test("get_page and update_page read and edit a stored page", async () => {
  const mcp = started(home());
  await mcp.init();
  const set = await settled(mcp, "set_page", { mdx: "# one\n" });
  const { id } = setReply(set.text);
  const before = await mcp.call("get_page", { page: id });
  expect(before.text).toBe("# one\n");

  const updated = await mcp.call("update_page", {
    page: id,
    edits: [{ old_text: "one", new_text: "two" }],
  });
  expect(updated.isError).toBe(false);
  expect(setReply(updated.text).id).toBe(id);
  const after = await mcp.call("get_page", { page: id });
  expect(after.text).toBe("# two\n");

  const missing = await mcp.call("get_page", { page: "nope" });
  expect(missing.isError).toBe(true);
  expect(missing.text).toContain("no page nope");
}, 90_000);

test("the guide's example page builds", async () => {
  const mcp = started(home());
  await mcp.init();
  const guide = await mcp.call("page_guide");
  const example = /```mdx\n([\s\S]*?)```/.exec(guide.text)?.[1];
  expect(example).toBeDefined();
  const set = await settled(mcp, "set_page", { mdx: example! });
  expect(set.isError).toBe(false);
}, 90_000);

test("every mcp process shares one page server; pages outlive it", async () => {
  const dir = home();
  const [a, b] = [started(dir), started(dir)];
  await Promise.all([a.init(), b.init()]);
  await Promise.all([settled(a, "list_pages"), settled(b, "list_pages")]);
  const pid = pageServerPid(dir);
  expect(pid).toBeDefined();
  const lock = JSON.parse(readFileSync(lockFile(dir), "utf8")) as {
    url: string;
  };
  const clients = await fetch(new URL("/_n6k/control/clients", lock.url), {
    headers: rootHeader(dir),
  });
  expect(await clients.text()).toBe("2");

  const set = await a.call("set_page", { mdx: "# shared" });
  const shared = setReply(set.text);
  expect(await pageIds(b)).toEqual([shared.id]);

  a.proc.kill();
  await a.proc.exited;
  expect(await exited(pid!, GRACE_MS * 3)).toBe(false);
  b.proc.kill();
  await b.proc.exited;
  expect(await exited(pid!, GRACE_MS * 10 + 5000)).toBe(true);
  expect(pageServerPid(dir)).toBeUndefined();

  const again = started(dir);
  await again.init();
  const after = await settled(again, "list_pages");
  expect(pageServerPid(dir)).not.toBe(pid);
  const [relisted] = JSON.parse(after.text) as { page: string; url: string }[];
  expect(relisted?.page).toBe(shared.id);
  const json = await fetch(
    ...withToken(
      new URL(PAGE_PREFIX + shared.id, relisted!.url),
      relisted!.url,
    ),
  );
  expect(json.status).toBe(200);
}, 120_000);

test("the core tools are listed", async () => {
  const { client } = await mcpClient();
  const { tools } = await client.listTools();
  expect(tools.map((t) => t.name)).toEqual(
    expect.arrayContaining([
      "set_page",
      "list_pages",
      "remove_page",
      "check_page",
      "sign_in",
      "search_components",
      "describe_components",
    ]),
  );
});

test("instructions are the server's", async () => {
  const { client } = await mcpClient();
  expect(client.getInstructions()).toBe(INSTRUCTIONS);
});

test("a set_page whose build fails is an error that carries the page id", async () => {
  const { client } = await mcpClient(
    fakePages({
      setPage: async () => {
        throw new PagesError("build failed");
      },
    }),
  );
  const reply = await client.callTool({
    name: "set_page",
    arguments: { mdx: "<Nope" },
  });
  expect(reply.isError).toBe(true);
  expect(setReply(textOf(reply)).id).toMatch(/^[0-9a-z]{12}$/);
});

test("check_page leaves stacks out when asked", async () => {
  const check: RenderCheck = {
    sources: [],
    errors: [{ part: "Metric", message: "bad", componentStack: "at Metric" }],
    queryErrors: [],
    pending: [],
    hasData: false,
    waitMs: 10,
  };
  const { client } = await mcpClient(
    fakePages({ checkPage: async () => check }),
  );
  const call = (stacks?: boolean) =>
    client
      .callTool({
        name: "check_page",
        arguments: { page: "p", timeout_ms: 10, stacks },
      })
      .then(textOf);
  expect(await call()).toContain("at Metric");
  expect(await call(false)).not.toContain("at Metric");
});
