import { afterEach, expect, test } from "bun:test";
import path from "node:path";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import {
  GRACE_MS,
  lockFile,
  serverStatus,
  setReply,
  spawnMcp,
  stopPageServer,
  tempHome,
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

async function baseUrl(home: string): Promise<string> {
  for (let i = 0; i < 300; i++) {
    if (existsSync(lockFile(home))) {
      const lock: { url?: string } = JSON.parse(
        readFileSync(lockFile(home), "utf8") || "{}",
      );
      if (lock.url) return lock.url;
    }
    await Bun.sleep(100);
  }
  throw new Error("pages did not write its lock");
}

const status = (base: string, page: string) =>
  fetch(new URL(`${page}/`, base)).then((r) => r.status);

async function until(check: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 50; i++) {
    if (await check()) return;
    await Bun.sleep(100);
  }
}

test("pages serves --pages-dir, follows files added and removed, and outlives the grace period", async () => {
  const { home, pages } = dirs();
  writeFileSync(path.join(pages, "a.mdx"), "# A\n");
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env))
    if (v !== undefined && !k.startsWith("XDG_")) env[k] = v;
  const proc = Bun.spawn(
    ["bun", CLI, "pages", "--pages-dir", pages, "--port", "0"],
    {
      env: { ...env, HOME: home, N6K_UI_GRACE_MS: String(GRACE_MS) },
      stdout: "ignore",
      stderr: "ignore",
    },
  );
  cleanup.push(() => proc.kill());
  const base = await baseUrl(home);
  expect(await status(base, "a")).toBe(200);

  writeFileSync(path.join(pages, "b.mdx"), "# B\n");
  await until(async () => (await status(base, "b")) === 200);
  expect(await status(base, "b")).toBe(200);

  rmSync(path.join(pages, "a.mdx"));
  await until(async () => (await status(base, "a")) === 404);
  expect(await status(base, "a")).toBe(404);

  await Bun.sleep(GRACE_MS * 3);
  expect(proc.exitCode).toBeNull();
  expect(await status(base, "b")).toBe(200);
}, 60_000);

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
