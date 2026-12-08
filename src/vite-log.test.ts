import { expect, test } from "bun:test";
import path from "node:path";

test("stderrLogger keeps stdout empty and drops messages below its level", async () => {
  const proc = Bun.spawn(
    [
      process.execPath,
      "-e",
      `const { stderrLogger } = await import(${JSON.stringify(path.join(import.meta.dir, "vite-log.ts"))});
const log = stderrLogger("warn");
log.info("INFO"); log.warn("WARN"); log.error("ERROR");`,
    ],
    { stdout: "pipe", stderr: "pipe" },
  );
  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  expect(stdout).toBe("");
  expect(stderr).toContain("WARN");
  expect(stderr).toContain("ERROR");
  expect(stderr).not.toContain("INFO");
});
