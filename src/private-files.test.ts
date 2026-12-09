import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { openLog } from "./log";
import { PageStore } from "./page-server/store";
import { privateDir } from "./paths";

const modeOf = (file: string) => statSync(file).mode & 0o777;
const tmp = () => mkdtempSync(path.join(os.tmpdir(), "n6k-private-"));

test("privateDir creates a dir only the user can open, and tightens one that exists", () => {
  const fresh = path.join(tmp(), "a", "b");
  privateDir(fresh);
  expect(modeOf(fresh)).toBe(0o700);
  const open = path.join(tmp(), "open");
  mkdirSync(open, { mode: 0o755 });
  privateDir(open);
  expect(modeOf(open)).toBe(0o700);
});

test("a log file is readable only by the user", () => {
  const file = path.join(tmp(), "x.log");
  openLog(file, "t").info("hi");
  expect(modeOf(file)).toBe(0o600);
});

test("a page file is readable only by the user", async () => {
  const dir = path.join(tmp(), "pages");
  const store = new PageStore(
    dir,
    "layout.tsx",
    () => {},
    () => ({ data: {} }) as never,
  );
  try {
    await store.set("p", "# hi\n");
    expect(modeOf(path.join(dir, "p.mdx"))).toBe(0o600);
  } finally {
    store.close();
  }
});
