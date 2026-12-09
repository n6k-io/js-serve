import { rmSync } from "node:fs";
import { afterEach, expect, test } from "bun:test";
import {
  listening,
  settled,
  setReply,
  spawnMcp,
  stopPageServer,
  tempHome,
  tokenHeader,
  type Mcp,
} from "../mcp/harness";
import { QUERY_PREFIX, httpConnection } from "./query-wire";

const N6KD = Bun.which("n6kd");

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanup.splice(0).toReversed()) fn();
});

function started(dir: string): Mcp {
  const mcp = spawnMcp(dir);
  cleanup.push(() => mcp.proc.kill());
  return mcp;
}

async function count(pageId: string, pageUrl: string): Promise<unknown> {
  const rows = await httpConnection(
    new URL(`${QUERY_PREFIX}${pageId}`, pageUrl).href,
    tokenHeader(pageUrl),
  ).query("SELECT count(*) AS n FROM memory.main.t");
  return rows.toArray()[0]?.toJSON().n;
}

test.skipIf(!N6KD)(
  "an alias attached through MCP is read by pages, and still after the page server restarts",
  async () => {
    const port = 20_000 + Math.floor(Math.random() * 20_000);
    const gateway = Bun.spawn(
      [
        N6KD!,
        "-c",
        "CREATE TABLE t AS SELECT i AS id FROM range(3) r(i)",
        "--addr",
        `127.0.0.1:${port}`,
      ],
      { stdout: "ignore", stderr: "ignore" },
    );
    cleanup.push(() => gateway.kill());
    await listening(`http://127.0.0.1:${port}/`);
    const dir = tempHome();
    cleanup.push(() => {
      stopPageServer(dir);
      rmSync(dir, { recursive: true, force: true });
    });

    const mcp = started(dir);
    await mcp.init();
    const added = await settled(mcp, "add_server", {
      name: "gw",
      url: `ws://127.0.0.1:${port}/ws`,
    });
    expect(added.isError).toBe(false);
    const attached = await mcp.call("attach", {
      server: "gw",
      catalog: "memory",
    });
    expect(attached.isError).toBe(false);
    const set = await mcp.call("set_page", { mdx: "# p\n" });
    const page = setReply(set.text);
    expect(await count(page.id, page.url)).toBe(3n);

    stopPageServer(dir);
    mcp.proc.kill();
    await mcp.proc.exited;

    const next = started(dir);
    await next.init();
    const listed = await settled(next, "list_pages");
    expect(listed.isError).toBe(false);
    const pages = JSON.parse(listed.text) as { page: string; url: string }[];
    const again = pages.find((p) => p.page === page.id);
    expect(again).toBeDefined();
    expect(await count(page.id, again!.url)).toBe(3n);
  },
  120_000,
);
