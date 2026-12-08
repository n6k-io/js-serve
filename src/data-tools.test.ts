import { rmSync } from "node:fs";
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Subprocess } from "bun";
import {
  configFile,
  spawnMcp,
  stopPageServer,
  tempHome,
  type Mcp,
  setReply,
  tokenHeader,
} from "./mcp-harness";
import { QUERY_PREFIX, httpConnection } from "./query-wire";

const N6KD = Bun.which("n6kd");
const PORT = 20_000 + Math.floor(Math.random() * 20_000);
const URL_WS = `ws://127.0.0.1:${PORT}/ws`;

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

function started(dir: string, args: string[] = []): Mcp {
  const mcp = spawnMcp(dir, args);
  cleanup.push(() => mcp.proc.kill());
  return mcp;
}

let gateway: Subprocess | undefined;

beforeAll(async () => {
  if (!N6KD) return;
  gateway = Bun.spawn(
    [
      N6KD,
      "-c",
      "CREATE TABLE t AS SELECT i AS id FROM range(3) r(i)",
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
  "attach works after the config file is emptied under a running server",
  async () => {
    const dir = home();
    const mcp = started(dir);
    await mcp.init();
    const added = await mcp.call("add_server", { name: "gw", url: URL_WS });
    expect(added.isError).toBe(false);
    const attached = await mcp.call("attach", {
      server: "gw",
      catalog: "memory",
    });
    expect(attached.isError).toBe(false);

    await Bun.write(configFile(dir), "servers: {}\n");
    await mcp.call("add_server", { name: "gw", url: URL_WS });
    const again = await mcp.call("attach", { server: "gw", catalog: "memory" });
    expect(again.text).not.toContain("already exists");
    expect(again.isError).toBe(false);
    const rows = await mcp.call("query", {
      sql: "SELECT count(*) AS n FROM memory.main.t",
    });
    expect(rows.text).toContain("3");
  },
  60_000,
);

test.skipIf(!N6KD)(
  "servers and aliases are saved, shared by pages, and survive a restart",
  async () => {
    const dir = home();
    const mcp = started(dir);
    await mcp.init();

    const none = await mcp.call("list_servers");
    expect(none.text).toBe("no servers; add one with add_server");
    const bad = await mcp.call("add_server", { name: "a b", url: URL_WS });
    expect(bad.isError).toBe(true);
    const noWs = await mcp.call("add_server", {
      name: "gw",
      url: `ws://127.0.0.1:${PORT}`,
    });
    expect(noWs.text).toContain("must end in /ws");

    const added = await mcp.call("add_server", { name: "gw", url: URL_WS });
    expect(added.isError).toBe(false);
    expect(added.text).toContain("Added gw; it is saved");
    expect(await Bun.file(configFile(dir)).text()).toContain(URL_WS);
    const again = await mcp.call("add_server", { name: "gw2", url: URL_WS });
    expect(again.text).toContain('already added as server "gw"');

    const everyServer = await mcp.call("list_catalogs");
    expect(everyServer.text).toBe("gw.memory");
    const oneServer = await mcp.call("list_catalogs", { server: "gw" });
    expect(oneServer.text).toBe("memory");

    const attached = await mcp.call("attach", {
      server: "gw",
      catalog: "memory",
    });
    expect(attached.text).toContain("memory.main.t: id BIGINT");
    const taken = await mcp.call("attach", { server: "gw", catalog: "memory" });
    expect(taken.text).toContain('alias "memory" is already attached from gw');
    const listed = await mcp.call("list_servers");
    expect(listed.text).toBe(
      `gw: ${URL_WS}, connected, 1 tool, attached: memory`,
    );
    expect(await Bun.file(configFile(dir)).text()).toContain("catalog: memory");

    const reply = await mcp.call("set_page", { mdx: "# p\n" });

    const page = setReply(reply.text);
    const rows = await httpConnection(
      new URL(`${QUERY_PREFIX}${page.id}`, page.url).href,
      tokenHeader(page.url),
    ).query("SELECT count(*) AS n FROM memory.main.t");
    expect(rows.toArray()[0]?.toJSON()).toEqual({ n: 3n });

    stopPageServer(dir);
    mcp.proc.kill();
    await mcp.proc.exited;

    const next = started(dir);
    await next.init();
    const after = await next.call("list_pages");
    const [{ url }] = JSON.parse(after.text) as { url: string }[];
    const reread = await httpConnection(
      new URL(`${QUERY_PREFIX}${page.id}`, url).href,
      tokenHeader(url),
    ).query("SELECT count(*) AS n FROM memory.main.t");
    expect(reread.toArray()[0]?.toJSON()).toEqual({ n: 3n });

    const removed = await next.call("remove_server", { name: "gw" });
    expect(removed.text).toContain("removed gw and its aliases memory");
    const empty = await next.call("list_servers");
    expect(empty.text).toBe("no servers; add one with add_server");
  },
  120_000,
);

test.skipIf(!N6KD)(
  "a login stored while running is used without a restart",
  async () => {
    const port = PORT + 1;
    const ws = `ws://127.0.0.1:${port}/ws`;
    const locked = Bun.spawn(
      [
        N6KD!,
        "-c",
        "SELECT 1",
        "--api-key",
        "k3y",
        "--addr",
        `127.0.0.1:${port}`,
      ],
      { stdout: "ignore", stderr: "ignore" },
    );
    cleanup.push(() => locked.kill());
    for (let i = 0; i < 100; i++) {
      const up = await fetch(`http://127.0.0.1:${port}/`).then(
        () => true,
        () => false,
      );
      if (up) break;
      await Bun.sleep(100);
    }
    const dir = home();
    const mcp = started(dir);
    await mcp.init();

    const refused = await mcp.call("add_server", { name: "locked", url: ws });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain(`127.0.0.1:${port} needs a sign-in`);
    expect(refused.text).toContain(`n6kd auth login 127.0.0.1:${port}`);

    const login = Bun.spawn(
      [N6KD!, "auth", "login", "--server", ws, "--api-key", "k3y"],
      { env: { ...process.env, HOME: dir }, stdout: "ignore", stderr: "pipe" },
    );
    expect(await login.exited).toBe(0);

    const added = await mcp.call("add_server", { name: "locked", url: ws });
    expect(added.isError).toBe(false);
    const catalogs = await mcp.call("list_catalogs", { server: "locked" });
    expect(catalogs.text).toBe("memory");
  },
  120_000,
);

const SLOW =
  "SELECT sum(hash(i)) AS n FROM range(400000000) r(i), memory.main.t";

test.skipIf(!N6KD)(
  "set_page names slow parts and query errors; check_page waits for the slow ones",
  async () => {
    const dir = home();
    const mcp = started(dir);
    await mcp.init();
    await mcp.call("add_server", { name: "gw", url: URL_WS });
    await mcp.call("attach", { server: "gw", catalog: "memory" });

    const set = await mcp.call("set_page", {
      mdx: [
        `<Metric label="Rows" query="SELECT count(*) AS n FROM memory.main.t" value="sum(n)" />`,
        `<Metric label="Slow" query="${SLOW}" value="sum(n)" />`,
        `<Table query="SELECT flg FROM memory.main.t" />`,
      ].join("\n\n"),
    });
    expect(set.isError).toBe(false);
    const { id } = setReply(set.text);
    expect(set.text).toContain(
      `Still loading after 1000ms: Metric. To check them, call check_page("${id}", <timeout_ms>).`,
    );
    expect(set.text).toMatch(/- query: .*flg/);

    const checked = await mcp.call("check_page", {
      page: id,
      timeout_ms: 60_000,
    });
    expect(checked.text).not.toContain("Still loading");
    expect(checked.text).toMatch(/parts rendered with their data in \d+ms/);
    expect(checked.text).toMatch(/- query: .*flg/);
  },
  120_000,
);

test("--config names the config file; a bad one is reported", async () => {
  const dir = home();
  const file = `${dir}/elsewhere.yaml`;
  await Bun.write(file, "servers:\n  x:\n    url: http://nope\n");
  const mcp = started(dir, ["--config", file]);
  await mcp.init();
  const listed = await mcp.call("list_servers");
  expect(listed.isError).toBe(true);
  expect(listed.text).toContain(file);
  expect(listed.text).toContain("is not a n6k(s):// or ws(s):// URL");
}, 60_000);
