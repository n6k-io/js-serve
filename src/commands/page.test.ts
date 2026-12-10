import { afterAll, expect, test } from "bun:test";
import path from "node:path";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";

const CLI = path.join(import.meta.dir, "..", "cli.ts");
const dir = mkdtempSync(path.join(os.tmpdir(), "n6k-static-check-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function staticCheck(
  name: string,
  mdx: string,
): Promise<{ code: number; stderr: string }> {
  const file = path.join(dir, name);
  writeFileSync(file, mdx);
  const proc = Bun.spawn(["bun", CLI, "page", file, "--static-check"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stderr).text(),
  ]);
  return { code, stderr };
}

test("--static-check exits 0 for a page that renders, without querying", async () => {
  const { code, stderr } = await staticCheck(
    "ok.mdx",
    `---\nattach:\n  db: ws://127.0.0.1:9/ws\n---\n# Ok\n\n<Table data="db.t" />\n`,
  );
  expect(stderr).toBe("");
  expect(code).toBe(0);
}, 60_000);

test("--static-check prints a render error and exits non-zero", async () => {
  const { code, stderr } = await staticCheck(
    "throws.mdx",
    `# Throws\n\n{(() => { throw new Error("boom-static") })()}\n`,
  );
  expect(stderr).toContain("boom-static");
  expect(code).toBe(1);
}, 60_000);

test("--static-check exits non-zero when the MDX does not build", async () => {
  const { code, stderr } = await staticCheck("broken.mdx", `# Broken\n\n<div\n`);
  expect(stderr).not.toBe("");
  expect(code).toBe(1);
}, 60_000);
