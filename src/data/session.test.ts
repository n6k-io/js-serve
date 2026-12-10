import path from "node:path";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Subprocess } from "bun";
import { DataSession } from "./session";
import { LoginTokens } from "../auth/login-tokens";
import { listening } from "../mcp/harness";
import { parseConfig } from "../mcp/config";
import { nativeOrReason } from "../native";
import { secretDir } from "../paths";
import { SavedLogins, scopeOf } from "../auth/saved-logins";
import { QUIET } from "../test-kit";

const N6KD = Bun.which("n6kd");

const SCHEMA = `
ATTACH ':memory:' AS app;
CREATE TABLE app.main.users (id INTEGER PRIMARY KEY, name VARCHAR);
INSERT INTO app.main.users VALUES (1, 'Ada'), (2, 'Grace');
`;

const PERMS = `
catalogs:
  app:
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
`;

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanup.splice(0).toReversed()) fn();
});

const gateways: Subprocess[] = [];
let root: string;
let shared: { ws: string; port: number };

async function n6kd(args: string[]): Promise<{ ws: string; port: number }> {
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  const proc = Bun.spawn([N6KD!, ...args, "--addr", `127.0.0.1:${port}`], {
    stdout: "ignore",
    stderr: "ignore",
  });
  gateways.push(proc);
  await listening(`http://127.0.0.1:${port}/`);
  return { ws: `ws://127.0.0.1:${port}/ws`, port };
}

beforeAll(async () => {
  if (!N6KD) return;
  root = mkdtempSync(path.join(tmpdir(), "n6k-data-session-"));
  const schema = path.join(root, "schema.sql");
  const perms = path.join(root, "perms.yml");
  await Bun.write(schema, SCHEMA);
  await Bun.write(perms, PERMS);
  shared = await n6kd(["-f", schema, "--perms", perms]);
}, 30_000);

afterAll(() => {
  for (const proc of gateways) proc.kill();
  if (root) rmSync(root, { recursive: true, force: true });
});

// A session on a config file of its own, reading logins `n6kd auth login` stores under home.
function session(
  home = mkdtempSync(path.join(tmpdir(), "n6k-session-")),
  signsIn?: string,
) {
  const store = new SavedLogins(secretDir({ HOME: home }));
  const tokens = new LoginTokens(store, QUIET);
  const file = path.join(home, "servers.yaml");
  const reads = { n: 0 };
  const s = new DataSession(file, nativeOrReason(QUIET), QUIET, {
    stamp: () => store.stamp(),
    token: (url) => {
      reads.n++;
      return tokens.token(url);
    },
    forget: (url) => tokens.forget(url),
    issuer: async (url) => (url === signsIn ? "https://idp" : undefined),
    signInLink: async () => {},
    logout: async (url) => [scopeOf(url)],
  });
  cleanup.push(() => {
    s.stop();
    rmSync(home, { recursive: true, force: true });
  });
  return { s, file, home, reads };
}

const first = (csv: string) => csv.split("\n", 2)[1];

const saved = (file: string) => parseConfig(readFileSync(file, "utf8"), file);

test.skipIf(!N6KD)(
  "an attached alias is queried on its server; execute makes local tables; local files are refused",
  async () => {
    const { s, file } = session();
    await s.addServer("users", shared.ws);
    expect(await s.attach("users", "app", "remote")).toContain(
      "remote.main.users",
    );
    expect(saved(file).aliases.remote).toEqual({
      server: "users",
      catalog: "app",
    });
    expect(s.sources().catalogs).toEqual({ remote: "app" });

    const names = await s.query(
      "SELECT name FROM remote.main.users ORDER BY id",
    );
    expect(names).toContain("Ada");
    expect(names).toContain("Grace");
    await s.execute(
      "CREATE TABLE local_users AS SELECT * FROM remote.main.users",
    );
    expect(first(await s.query("SELECT count(*) AS n FROM local_users"))).toBe(
      "2",
    );
    await expect(
      s.query("SELECT * FROM read_csv('/etc/hosts')"),
    ).rejects.toThrow();
  },
  60_000,
);

test.skipIf(!N6KD)(
  "a config file emptied under a running session is read again",
  async () => {
    const { s, file } = session();
    await s.addServer("gw", shared.ws);
    await s.attach("gw", "app");
    await Bun.write(file, "servers: {}\n");

    await s.addServer("gw", shared.ws);
    await s.attach("gw", "app");
    expect(
      first(await s.query("SELECT count(*) AS n FROM app.main.users")),
    ).toBe("2");
  },
  60_000,
);

test.skipIf(!N6KD)(
  "bad names, a server added twice and a taken alias are refused; removing a server drops its aliases",
  async () => {
    const { s, file } = session();
    await expect(s.addServer("a b", shared.ws)).rejects.toThrow();
    await expect(
      s.addServer("gw", `ws://127.0.0.1:${shared.port}`),
    ).rejects.toThrow();
    await s.addServer("gw", shared.ws);
    await expect(s.addServer("gw", shared.ws)).rejects.toThrow();
    await expect(s.addServer("gw2", shared.ws)).rejects.toThrow();
    expect(Object.keys(saved(file).servers)).toEqual(["gw"]);

    await s.attach("gw", "app");
    await expect(s.attach("gw", "app")).rejects.toThrow();
    await expect(s.attach("gw", "app", "temp")).rejects.toThrow();

    await s.removeServer("gw");
    expect(saved(file)).toEqual({ servers: {}, aliases: {} });
    expect(s.sources().data).toEqual({});
    await expect(s.query("SELECT * FROM app.main.users")).rejects.toThrow();
  },
  60_000,
);

test.skipIf(!N6KD)(
  "a server's own tools, prompts and docs are listed and served, and go with it",
  async () => {
    const { s } = session();
    await s.addServer("shop", shared.ws);
    const listed = await s.remoteListing();
    expect(listed.errors).toEqual({});
    expect(listed.tools.map((t) => t.name)).toContain("shop_whoami");
    expect(listed.prompts.map((p) => p.name)).toContain("shop_app_open_orders");
    expect(listed.resources.map((r) => r.uri)).toContain("n6k://shop/app");

    const shop = await s.remoteFor("shop_whoami");
    const whoami = await shop.callTool("shop_whoami", {});
    expect(whoami.isError).toBeFalsy();
    const prompt = await shop.getPrompt("shop_app_open_orders", {
      customer: "Ada",
    });
    expect(JSON.stringify(prompt.messages)).toContain("Ada");
    const docs = await shop.readResource("n6k://shop/app");
    expect(JSON.stringify(docs.contents)).toContain("Amounts are in cents.");

    const connections = "SELECT count(*) AS n FROM n6k_connections()";
    expect(first(await s.query(connections))).toBe("1");
    await s.removeServer("shop");
    const after = await s.remoteListing();
    expect(after.tools).toEqual([]);
    expect(after.prompts).toEqual([]);
    await expect(s.remoteFor("shop_whoami")).rejects.toThrow();
    expect(first(await s.query(connections))).toBe("0");
  },
  60_000,
);

test.skipIf(!N6KD)(
  "a login stored while running is used without a restart, in place of what the name last dialed",
  async () => {
    const locked = await n6kd(["-c", "SELECT 1", "--api-key", "k3y"]);
    const { s, file, home, reads } = session(undefined, locked.ws);
    await s.addServer("locked", shared.ws);
    await Bun.write(file, "servers: {}\n");
    await expect(s.addServer("locked", locked.ws)).rejects.toThrow(
      "needs a sign-in",
    );
    const tried = reads.n;
    await expect(s.addServer("locked", locked.ws)).rejects.toThrow(
      "needs a sign-in",
    );
    expect(reads.n).toBe(tried);

    const login = Bun.spawn(
      [N6KD!, "auth", "login", "--server", locked.ws, "--api-key", "k3y"],
      {
        env: { ...process.env, HOME: home },
        stdout: "ignore",
        stderr: "ignore",
      },
    );
    expect(await login.exited).toBe(0);

    await s.addServer("locked", locked.ws);
    expect(await s.listCatalogs("locked")).toContain("memory");
  },
  60_000,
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

async function until(done: () => boolean, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (!done()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await Bun.sleep(10);
  }
}

test.skipIf(!N6KD)(
  "a dropped connection is redialed for queries and tools",
  async () => {
    const proxy = dropProxy(shared.port);
    const ws = `ws://127.0.0.1:${proxy.port}/ws`;
    const { s } = session();
    await s.addServer("users", ws);
    await s.attach("users", "app", "r");
    const count = "SELECT count(*) AS n FROM r.main.users";
    expect(first(await s.query(count))).toBe("2");
    const remote = await s.remoteFor("users_whoami");

    const before = proxy.opened();
    proxy.drop();
    await until(() => remote.closed);

    const redialed = await s.remoteFor("users_whoami");
    const whoami = await redialed.callTool("users_whoami", {});
    expect(whoami.isError).toBeFalsy();
    expect(first(await s.query(count))).toBe("2");
    expect(proxy.opened()).toBeGreaterThan(before);
  },
  60_000,
);

test("a config file that does not parse fails each call, naming the file", async () => {
  const { s, file } = session();
  await Bun.write(file, "servers:\n  x:\n    url: http://nope\n");
  await expect(s.listServers()).rejects.toThrow(file);
  await expect(s.addServer("y", "ws://127.0.0.1:1/ws")).rejects.toThrow(file);
});
