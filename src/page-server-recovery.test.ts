import path from "node:path";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { afterEach, expect, test } from "bun:test";
import { CONTROL_PROTOCOL, alive } from "./page-lock";
import {
  GRACE_MS,
  homeEnv,
  lockFile,
  stopPageServer,
  tempHome,
} from "./mcp-harness";
import { fakePages, mcpClient } from "./test-kit";

const CLI = path.join(import.meta.dir, "cli.ts");
const PROCESS = path.join(import.meta.dir, "page-server-process.ts");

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

function lockFake(
  dir: string,
  fake: { pid: number; port: number },
  protocol: number,
) {
  const lock = {
    pid: fake.pid,
    port: fake.port,
    url: `http://127.0.0.1:${fake.port}/`,
    version: "0",
    protocol,
  };
  mkdirSync(path.dirname(lockFile(dir)), { recursive: true });
  writeFileSync(lockFile(dir), JSON.stringify(lock));
  return lock;
}

const OPTIONS = { hostname: "127.0.0.1", port: 0, origins: [] };

type Ran<T> = { value?: T; error?: string };

// page-server-process.ts keeps its lock under the HOME it was loaded with, so it runs in a process with dir as HOME.
async function inHome<T>(dir: string, call: string): Promise<Ran<T>> {
  const code = `import * as server from ${JSON.stringify(PROCESS)};
let out;
try { out = { value: await (${call}) }; } catch (err) { out = { error: String(err) }; }
console.log(JSON.stringify(out));
process.exit(0);`;
  const proc = Bun.spawn(["bun", "-e", code], {
    env: { ...homeEnv(dir), N6K_UI_GRACE_MS: String(GRACE_MS) },
    stdout: "pipe",
    stderr: "inherit",
  });
  return JSON.parse(await new Response(proc.stdout).text()) as Ran<T>;
}

type Running = { pid: number; pagesDir?: string };

const never = () => new Promise(() => {});

test("tools answer while the page server never does", async () => {
  const { client } = await mcpClient(
    fakePages({
      baseUrl: never,
      listPages: never,
      setPage: never,
      remoteListing: never,
    }),
  );
  const { tools } = await client.listTools();
  expect(tools.length).toBeGreaterThan(0);
  const docs = await client.callTool({
    name: "describe_component",
    arguments: { name: "Slider" },
  });
  expect(docs.isError).toBeFalsy();
});

test("a server with another control protocol is replaced", async () => {
  const dir = home();
  const pages = mkdtempSync(path.join(os.tmpdir(), "n6k-pages-dir-"));
  cleanup.push(() => rmSync(pages, { recursive: true, force: true }));
  const fake = await fakeServer();
  lockFake(dir, fake, CONTROL_PROTOCOL - 1);
  const { value, error } = await inHome<Running>(
    dir,
    `server.findOrStartServer(${JSON.stringify({ ...OPTIONS, pagesDir: pages })})`,
  );
  expect(error).toBeUndefined();
  expect(value?.pid).not.toBe(fake.pid);
  expect(value?.pagesDir).toBe(pages);
  expect(alive(fake.pid)).toBe(false);
}, 30_000);

test("a server rejecting the control token is reported; restartServer replaces it", async () => {
  const dir = home();
  const fake = await fakeServer();
  const lock = lockFake(dir, fake, CONTROL_PROTOCOL);
  const { value, error } = await inHome<
    [string | undefined, { was: Running; started: Running }]
  >(
    dir,
    `[await server.healthIssue(${JSON.stringify(lock)}), await server.restartServer(${JSON.stringify(OPTIONS)})]`,
  );
  expect(error).toBeUndefined();
  const [issue, restarted] = value!;
  expect(issue).toBeDefined();
  expect(restarted.was.pid).toBe(fake.pid);
  expect(restarted.started.pid).not.toBe(fake.pid);
  expect(alive(fake.pid)).toBe(false);
}, 30_000);

test("a port held by another process is reported, not killed", async () => {
  const foreign = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () => new Response("other"),
  });
  cleanup.push(() => void foreign.stop(true));
  const { error } = await inHome(
    home(),
    `server.findOrStartServer(${JSON.stringify({ ...OPTIONS, port: foreign.port })})`,
  );
  expect(error).toContain(String(process.pid));
  const res = await fetch(foreign.url);
  expect(await res.text()).toBe("other");
}, 30_000);
