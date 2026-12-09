import os from "node:os";
import path from "node:path";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { afterAll, expect, test } from "bun:test";
import { findFont } from "./assets";
import { serveFavicon, serveFont, serveSource, sourceUrl } from "./files-route";
import { SERVE_NODE_MODULES } from "../paths";
import type { ServedPage, Site } from "./server";
import { fakeRes } from "../test-kit";

const dir = mkdtempSync(path.join(os.tmpdir(), "n6k-files-route-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function siteWith(key: string, text: string): Site {
  const file = path.join(dir, "p.mdx");
  writeFileSync(file, text);
  const page: ServedPage = {
    key,
    file,
    layout: "layout.tsx",
    layoutProps: { page: "p", source: sourceUrl(key) },
    title: "P",
    dataSources: () => ({ data: {}, tokens: {} }),
  };
  return {
    resolve: () => {},
    page: (k) => (k === key ? page : undefined),
    list: () => [key],
  };
}

const allowed = () => false;

async function source(site: Site, key: string) {
  const res = fakeRes();
  await serveSource(site, res, encodeURIComponent(key), allowed);
  return res;
}

function anyFontName(): string {
  const glob = new Bun.Glob("@fontsource*/*/files/*.woff2");
  for (const modules of SERVE_NODE_MODULES)
    for (const found of glob.scanSync({ cwd: modules, onlyFiles: true }))
      return path.basename(found);
  throw new Error("no fontsource font installed");
}

test("source route serves a page's .mdx by key", async () => {
  const site = siteWith("sales/revenue", "# Revenue\n");
  const ok = await source(site, "sales/revenue");
  expect(ok.status).toBe(200);
  expect(ok.headers["cache-control"]).toBe("no-store");
  expect(ok.headers["content-type"]).toStartWith("text/plain");
  expect(await ok.body()).toBe("# Revenue\n");
  const missing = await source(site, "sales/other");
  expect(missing.status).toBe(404);
});

test("source route serves the single page under the empty key", async () => {
  const ok = await source(siteWith("", "# One\n"), "");
  expect(ok.status).toBe(200);
  expect(await ok.body()).toBe("# One\n");
});

test("fonts are served under a page path", async () => {
  const name = anyFontName();
  expect(findFont(name)).toBeDefined();
  for (const at of ["/", "/p/"]) {
    const res = fakeRes();
    expect(serveFont(res, `${at}files/${name}`)).toBe(true);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toBe("font/woff2");
    expect(await res.bytes()).not.toBeEmpty();
  }
  expect(serveFont(fakeRes(), "/files/nope.woff2")).toBe(false);
  expect(serveFont(fakeRes(), `/${name}`)).toBe(false);
});

test("favicon is served", async () => {
  const res = fakeRes();
  serveFavicon(res);
  expect(res.status).toBe(200);
  expect(res.headers["content-type"]).toBe("image/x-icon");
  expect(await res.bytes()).not.toBeEmpty();
});
