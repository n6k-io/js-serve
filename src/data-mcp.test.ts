import path from "node:path";
import { rmSync } from "node:fs";
import { afterEach, expect, test } from "bun:test";
import type { Subprocess } from "bun";
import {
  spawnMcp,
  stopPageServer,
  tempHome,
  type Mcp,
  type Reply,
} from "./mcp-harness";

const N6KD = Bun.which("n6kd");
const KEY = "s3cret";

let cleanup: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanup.toReversed()) fn();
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

async function listening(port: number): Promise<void> {
  for (let i = 0; i < 100; i++) {
    const up = await fetch(`http://127.0.0.1:${port}/`).then(
      () => true,
      () => false,
    );
    if (up) return;
    await Bun.sleep(100);
  }
  throw new Error(`nothing listening on ${port}`);
}

const SCHEMA = `
ATTACH ':memory:' AS app;
CREATE TABLE app.main.users (id INTEGER PRIMARY KEY, name VARCHAR);
INSERT INTO app.main.users VALUES (1, 'Ada'), (2, 'Grace');
CREATE MACRO app.main.users_named(n) AS TABLE SELECT * FROM app.main.users WHERE name = n;
COMMENT ON TABLE app.main.users IS 'One row per user';
COMMENT ON COLUMN app.main.users.name IS 'display name';
COMMENT ON MACRO TABLE app.main.users_named IS 'users with this name';
CREATE TABLE app.main.orders (id INTEGER PRIMARY KEY, status VARCHAR);
`;

const PERMS = `
catalogs:
  app:
    description: "Users and their orders"
    hints: "Amounts are in cents."
    prompts:
      open_orders:
        description: "List open orders"
        args:
          customer: { description: "One customer" }
        template: "List open orders{{if .customer}} for {{.customer}}{{end}}."
    tables:
      main.users:
        select: true
      main.orders:
        select: true
        description: "One row per order"
        columns: { status: "open | shipped" }
`;

// An n6kd serving app with KEY, and a login for it stored under dir's HOME.
async function server(dir: string, perms = true): Promise<string> {
  const files = path.join(dir, "n6kd");
  await Bun.write(path.join(files, "schema.sql"), SCHEMA);
  await Bun.write(path.join(files, "perms.yml"), PERMS);
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  const proc: Subprocess = Bun.spawn(
    [
      N6KD!,
      "-f",
      path.join(files, "schema.sql"),
      ...(perms ? ["--perms", path.join(files, "perms.yml")] : []),
      "--api-key",
      KEY,
      "--addr",
      `127.0.0.1:${port}`,
    ],
    { stdout: "ignore", stderr: "ignore" },
  );
  cleanup.push(() => proc.kill());
  await listening(port);
  const ws = `ws://127.0.0.1:${port}/ws`;
  const login = Bun.spawn(
    [N6KD!, "auth", "login", "--server", ws, "--api-key", KEY],
    { env: { ...process.env, HOME: dir }, stdout: "ignore", stderr: "ignore" },
  );
  expect(await login.exited).toBe(0);
  return ws;
}

async function ok(mcp: Mcp, name: string, args: object = {}) {
  const reply = await mcp.call(name, args);
  expect({ name, isError: reply.isError, text: reply.text }).toMatchObject({
    isError: false,
  });
  return reply.text;
}

async function names(mcp: Mcp, method: string): Promise<string[]> {
  const reply: Reply & {
    result?: { prompts?: { name: string }[] };
  } = await mcp.request(method, {});
  const r = reply.result;
  return [
    ...(r?.tools ?? []).map((t) => t.name),
    ...(r?.prompts ?? []).map((p) => p.name),
    ...(r?.resources ?? []).map((x) => x.uri),
  ].toSorted();
}

test.skipIf(!N6KD)(
  "attach describes tables and functions; query and execute run SQL",
  async () => {
    const dir = home();
    const ws = await server(dir, false);
    const mcp = started(dir);
    await mcp.init();
    await ok(mcp, "add_server", { name: "users", url: ws });

    const attached = await ok(mcp, "attach", {
      server: "users",
      catalog: "app",
      alias: "remote",
    });
    expect(attached).toContain(
      `ran \`ATTACH '' AS "remote" (TYPE n6k, CONNECTION '`,
    );
    expect(attached).toContain(
      "remote.main.users: id INTEGER, name VARCHAR\n  One row per user\n  name: display name",
    );
    expect(attached).toEndWith(
      "functions:\nremote.main.users_named(n ANY): table\n  users with this name",
    );

    expect(
      await ok(mcp, "query", {
        sql: "SELECT id, name, NULL AS note FROM remote.main.users ORDER BY id",
      }),
    ).toBe("id,name,note\n1,Ada,NULL\n2,Grace,NULL\n(2 rows)");
    expect(
      await ok(mcp, "execute", {
        sql: "CREATE TABLE local_users AS SELECT * FROM remote.main.users",
      }),
    ).toStartWith("ran `CREATE TABLE local_users");
    expect(
      await ok(mcp, "query", { sql: "SELECT count(*) AS n FROM local_users" }),
    ).toBe("n\n2\n(1 row)");
    const local = await mcp.call("query", {
      sql: "SELECT * FROM read_csv('/etc/hosts')",
    });
    expect(local.isError).toBe(true);

    expect(await ok(mcp, "list_servers")).toBe(
      `users: ${ws}, connected, 1 tool, attached: remote`,
    );
    expect(await ok(mcp, "list_catalogs")).toBe("users.app\nusers.memory");
  },
  120_000,
);

test.skipIf(!N6KD)(
  "the server's own tools, prompts and docs are served, and go with it",
  async () => {
    const dir = home();
    const ws = await server(dir);
    const mcp = started(dir);
    await mcp.init();
    const added = await ok(mcp, "add_server", { name: "shop", url: ws });
    expect(added).toContain("; also serves 1 MCP tool: shop_whoami.");

    expect(await names(mcp, "tools/list")).toContain("shop_whoami");
    expect(await ok(mcp, "shop_whoami")).toBe('{"auth":"api_key"}');
    expect(await names(mcp, "prompts/list")).toEqual(["shop_app_open_orders"]);
    const prompt = await mcp.request("prompts/get", {
      name: "shop_app_open_orders",
      arguments: { customer: "Ada" },
    });
    expect(JSON.stringify(prompt.result)).toContain(
      "List open orders for Ada.",
    );
    expect(await names(mcp, "resources/list")).toContain("n6k://shop/app");
    const docs = await mcp.request("resources/read", { uri: "n6k://shop/app" });
    expect(docs.result?.contents?.[0]?.text).toContain("Amounts are in cents.");

    expect(await ok(mcp, "list_catalogs", { server: "shop" })).toBe(
      "app\n  Users and their orders",
    );
    const attached = await ok(mcp, "attach", {
      server: "shop",
      catalog: "app",
    });
    expect(attached).toContain("Users and their orders\n\ntables:\n");
    expect(attached).toContain(
      "app.main.orders: id INTEGER, status VARCHAR\n  One row per order\n  status: open | shipped",
    );
    expect(attached).toEndWith("full hints and examples: n6k://shop/app");
    expect(
      await ok(mcp, "query", {
        sql: "SELECT count(*) AS n FROM n6k_connections()",
      }),
    ).toBe("n\n1\n(1 row)");
    await ok(mcp, "remove_server", { name: "shop" });
    expect(await names(mcp, "tools/list")).not.toContain("shop_whoami");
    expect(await names(mcp, "prompts/list")).toEqual([]);
    expect(
      await ok(mcp, "query", {
        sql: "SELECT count(*) AS n FROM n6k_connections()",
      }),
    ).toBe("n\n0\n(1 row)");
  },
  120_000,
);

// Forwards TCP to target until drop() closes every connection made so far.
function dropProxy(target: number) {
  const live = new Set<{ terminate: () => void }>();
  let opened = 0;
  const listener = Bun.listen<{ upstream?: Bun.Socket; pending: Buffer[] }>({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      open(client) {
        opened++;
        client.data = { pending: [] };
        live.add(client);
        void Bun.connect<undefined>({
          hostname: "127.0.0.1",
          port: target,
          socket: {
            open(upstream) {
              client.data.upstream = upstream;
              live.add(upstream);
              for (const chunk of client.data.pending) upstream.write(chunk);
            },
            data(_upstream, chunk) {
              client.write(chunk);
            },
            close() {
              client.end();
            },
          },
        });
      },
      data(client, chunk) {
        if (client.data.upstream) client.data.upstream.write(chunk);
        else client.data.pending.push(Buffer.from(chunk));
      },
      close(client) {
        client.data.upstream?.end();
      },
    },
  });
  cleanup.push(() => listener.stop(true));
  return {
    port: listener.port,
    opened: () => opened,
    drop: () => {
      for (const socket of live) socket.terminate();
      live.clear();
    },
  };
}

test.skipIf(!N6KD)(
  "a dropped connection is redialed for queries and tools",
  async () => {
    const dir = home();
    const direct = await server(dir);
    const proxy = dropProxy(Number(new URL(direct).port));
    const ws = `ws://127.0.0.1:${proxy.port}/ws`;
    const login = Bun.spawn(
      [N6KD!, "auth", "login", "--server", ws, "--api-key", KEY],
      {
        env: { ...process.env, HOME: dir },
        stdout: "ignore",
        stderr: "ignore",
      },
    );
    expect(await login.exited).toBe(0);
    const mcp = started(dir);
    await mcp.init();
    await ok(mcp, "add_server", { name: "users", url: ws });
    await ok(mcp, "attach", { server: "users", catalog: "app", alias: "r" });
    const count = { sql: "SELECT count(*) AS n FROM r.main.users" };
    expect(await ok(mcp, "query", count)).toBe("n\n2\n(1 row)");

    const before = proxy.opened();
    proxy.drop();
    await Bun.sleep(500);

    expect(await ok(mcp, "users_whoami")).toBe('{"auth":"api_key"}');
    expect(await ok(mcp, "query", count)).toBe("n\n2\n(1 row)");
    expect(proxy.opened()).toBeGreaterThan(before);
    expect(await ok(mcp, "list_servers")).toBe(
      `users: ${ws}, connected, 1 tool, attached: r`,
    );
  },
  120_000,
);
