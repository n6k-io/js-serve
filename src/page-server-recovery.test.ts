import path from "node:path";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { afterEach, expect, test } from "bun:test";
import { CONTROL_PROTOCOL, alive } from "./page-lock";
import {
  lockFile,
  pageServerPid,
  settled,
  spawnMcp,
  stopPageServer,
  tempHome,
  type Mcp,
} from "./mcp-harness";

const CLI = path.join(import.meta.dir, "cli.ts");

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

// A process that looks like a page server from this checkout (its command
// line names cli.ts) and answers every request with 403.
async function fakeServer(): Promise<{ pid: number; port: number }> {
  const code = `const s = Bun.serve({ port: 0, fetch: () => new Response("no", { status: 403 }) }); console.log(s.port);`;
  const proc = Bun.spawn(["bun", "-e", code, CLI], { stdout: "pipe" });
  cleanup.push(() => proc.kill("SIGKILL"));
  const reader = proc.stdout.getReader();
  const { value } = await reader.read();
  return { pid: proc.pid, port: Number(new TextDecoder().decode(value)) };
}

function writeLock(dir: string, lock: object): void {
  mkdirSync(path.dirname(lockFile(dir)), { recursive: true });
  writeFileSync(lockFile(dir), JSON.stringify(lock));
}

test("initialize answers while the page server is starting", async () => {
  const mcp = started(home());
  const t = Date.now();
  await mcp.init();
  const tools = await mcp.request("tools/list", {});
  expect(Date.now() - t).toBeLessThan(1500);
  expect(tools.result?.tools?.length).toBeGreaterThan(0);
  const docs = await mcp.call("describe_component", { name: "Slider" });
  expect(docs.isError).toBe(false);
});

test("a server with another control protocol is replaced", async () => {
  const dir = home();
  const fake = await fakeServer();
  writeLock(dir, {
    pid: fake.pid,
    port: fake.port,
    url: `http://127.0.0.1:${fake.port}/`,
    version: "0",
    protocol: CONTROL_PROTOCOL - 1,
  });
  const mcp = started(dir);
  await mcp.init();
  const listed = await settled(mcp, "list_pages");
  expect(listed.isError).toBe(false);
  expect(alive(fake.pid)).toBe(false);
  expect(pageServerPid(dir)).not.toBe(fake.pid);
}, 30_000);

test("a server rejecting the control token is reported; restart_server replaces it", async () => {
  const dir = home();
  const fake = await fakeServer();
  writeLock(dir, {
    pid: fake.pid,
    port: fake.port,
    url: `http://127.0.0.1:${fake.port}/`,
    version: "0",
    protocol: CONTROL_PROTOCOL,
  });
  const mcp = started(dir);
  await mcp.init();
  const listed = await settled(mcp, "list_pages");
  expect(listed.isError).toBe(true);
  expect(listed.text).toContain(
    `page server pid ${fake.pid} rejected the control token (403). Call restart_server.`,
  );
  const restarted = await mcp.call("restart_server");
  expect(restarted.isError).toBe(false);
  expect(alive(fake.pid)).toBe(false);
  const relisted = await mcp.call("list_pages");
  expect(relisted.isError).toBe(false);
}, 30_000);

test("a port held by another process is reported, not killed", async () => {
  const foreign = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response("other"),
  });
  cleanup.push(() => void foreign.stop(true));
  const mcp = started(home(), ["--port", String(foreign.port)]);
  await mcp.init();
  const listed = await settled(mcp, "list_pages");
  expect(listed.isError).toBe(true);
  expect(listed.text).toContain(
    `port ${foreign.port} is in use by pid ${process.pid}`,
  );
  const res = await fetch(foreign.url);
  expect(await res.text()).toBe("other");
}, 30_000);
