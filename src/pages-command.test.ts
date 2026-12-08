import { afterEach, expect, test } from "bun:test";
import path from "node:path";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import {
  GRACE_MS,
  lockFile,
  serverStatus,
  setReply,
  spawnMcp,
  stopPageServer,
  tempHome,
  rootHeader,
} from "./mcp-harness";

const CLI = path.join(import.meta.dir, "cli.ts");

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanup.splice(0)) fn();
});

function dirs(): { home: string; pages: string } {
  const home = tempHome();
  const pages = mkdtempSync(path.join(os.tmpdir(), "n6k-pages-dir-"));
  cleanup.push(() => {
    stopPageServer(home);
    rmSync(home, { recursive: true, force: true });
    rmSync(pages, { recursive: true, force: true });
  });
  return { home, pages };
}

function homeEnv(home: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env))
    if (v !== undefined && !k.startsWith("XDG_")) env[k] = v;
  return { ...env, HOME: home, N6K_UI_GRACE_MS: String(GRACE_MS) };
}

async function listening(base: string): Promise<void> {
  for (let i = 0; i < 300; i++) {
    try {
      await fetch(new URL("favicon.ico", base));
      return;
    } catch {
      await Bun.sleep(100);
    }
  }
  throw new Error(`pages not listening at ${base}`);
}

const status = (base: string, page: string, headers = {}) =>
  fetch(new URL(`${page}/`, base), { headers }).then((r) => r.status);

async function until(check: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 50; i++) {
    if (await check()) return;
    await Bun.sleep(100);
  }
}

test("pages by hand: serves --pages-dir, follows its files, writes no lock, outlives the grace period", async () => {
  const { home, pages } = dirs();
  writeFileSync(path.join(pages, "a.mdx"), "# A\n");
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  const proc = Bun.spawn(
    ["bun", CLI, "pages", "--pages-dir", pages, "--port", String(port)],
    { env: homeEnv(home), stdout: "ignore", stderr: "ignore" },
  );
  cleanup.push(() => proc.kill());
  const base = `http://127.0.0.1:${port}/`;
  await listening(base);
  expect(existsSync(lockFile(home))).toBe(false);
  const root = rootHeader(home);
  const health = await fetch(new URL("_n6k/control/health", base), {
    headers: root,
  });
  expect(health.status).not.toBe(200);
  expect(await status(base, "a")).toBe(403);
  expect(await status(base, "a", root)).toBe(200);

  writeFileSync(path.join(pages, "b.mdx"), "# B\n");
  await until(async () => (await status(base, "b", root)) === 200);
  expect(await status(base, "b", root)).toBe(200);

  rmSync(path.join(pages, "a.mdx"));
  await until(async () => (await status(base, "a", root)) === 404);
  expect(await status(base, "a", root)).toBe(404);

  await Bun.sleep(GRACE_MS * 3);
  expect(proc.exitCode).toBeNull();
  expect(await status(base, "b", root)).toBe(200);
}, 60_000);

test("--exit-when-idle and --lock need --control", async () => {
  const { home } = dirs();
  for (const flag of [["--exit-when-idle"], ["--lock", "x.lock"]]) {
    const proc = Bun.spawn(["bun", CLI, "pages", ...flag], {
      env: homeEnv(home),
      stdout: "ignore",
      stderr: "pipe",
    });
    expect(await proc.exited).toBe(1);
    expect(await new Response(proc.stderr).text()).toContain("needs --control");
  }
});

test("mcp --pages-dir starts pages on that dir", async () => {
  const { home, pages } = dirs();
  const mcp = spawnMcp(home, ["--pages-dir", pages]);
  cleanup.push(() => mcp.proc.kill());
  await mcp.init();
  const set = await mcp.call("set_page", { mdx: "# p\n" });
  const { id } = setReply(set.text);
  expect(existsSync(path.join(pages, `${id}.mdx`))).toBe(true);
  expect(await serverStatus(home)).toContain(pages);
}, 60_000);
