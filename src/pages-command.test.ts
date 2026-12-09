import { afterEach, expect, test } from "bun:test";
import path from "node:path";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { Command } from "commander";
import { UsageError, pageServerOptions } from "./commands/options";
import { registerPages } from "./commands/pages";
import {
  GRACE_MS,
  homeEnv,
  listening,
  lockFile,
  rootHeader,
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
    {
      env: { ...homeEnv(home), N6K_UI_GRACE_MS: String(GRACE_MS) },
      stdout: "ignore",
      stderr: "ignore",
    },
  );
  cleanup.push(() => proc.kill());
  const base = `http://127.0.0.1:${port}/`;
  await listening(base, 30_000);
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
  for (const flags of [["--exit-when-idle"], ["--lock", "x.lock"]]) {
    const program = new Command().exitOverride();
    registerPages(program, {
      version: "0",
      exit: () => {
        throw new Error("exited");
      },
    });
    await expect(
      program.parseAsync(["pages", ...flags], { from: "user" }),
    ).rejects.toThrow(UsageError);
  }
});

test("--pages-dir reaches the page server's options as an absolute path", () => {
  const options = pageServerOptions({
    port: "0",
    host: "127.0.0.1",
    origin: [],
    ssr: true,
    pagesDir: "some/pages",
  });
  expect(options.pagesDir).toBe(path.resolve("some/pages"));
});
