import os from "node:os";
import path from "node:path";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { afterAll, expect, test } from "bun:test";
import { DEFAULT_LAYOUT } from "../paths";
import { pageData } from "./page-data";

const dir = mkdtempSync(path.join(os.tmpdir(), "n6k-page-data-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("the page's sources are n6k urls with their catalogs", async () => {
  const file = path.join(dir, "p.mdx");
  writeFileSync(file, "# p\n");
  const { data } = await pageData({
    key: "p",
    file,
    layout: DEFAULT_LAYOUT,
    layoutProps: { page: "p", source: "" },
    dataSources: () => ({
      data: { db: "wss://h:1/pre/ws", other: "ws://g/ws" },
      tokens: {},
      catalogs: { db: "memory" },
    }),
  });
  expect(data.sources).toEqual([
    { alias: "db", url: "n6ks://h:1/pre", catalog: "memory" },
    { alias: "other", url: "n6k://g", catalog: "other" },
  ]);
});
