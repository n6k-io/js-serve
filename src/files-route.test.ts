import os from "node:os";
import path from "node:path";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { afterAll, afterEach, expect, test } from "bun:test";
import { sourceUrl } from "./files-route";
import { ROOT, TEST_AUTH } from "./auth-kit";
import { startServer, type ServedPage, type Server, type Site } from "./server";

const dir = mkdtempSync(path.join(os.tmpdir(), "n6k-files-route-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.stop()));
});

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
  return { resolve: () => {}, page: (k) => (k === key ? page : undefined) };
}

async function serve(site: Site): Promise<Server> {
  const server = await startServer(site, {
    hostname: "127.0.0.1",
    port: 0,
    origins: [],
    auth: TEST_AUTH,
  });
  servers.push(server);
  return server;
}

test("source route serves a page's .mdx by key", async () => {
  const server = await serve(siteWith("sales/revenue", "# Revenue\n"));
  const ok = await fetch(new URL(sourceUrl("sales/revenue"), server.url), {
    headers: ROOT,
  });
  expect(ok.status).toBe(200);
  expect(ok.headers.get("cache-control")).toBe("no-store");
  expect(ok.headers.get("content-type")).toBe("text/plain; charset=utf-8");
  expect(await ok.text()).toBe("# Revenue\n");
  const missing = await fetch(new URL(sourceUrl("sales/other"), server.url), {
    headers: ROOT,
  });
  expect(missing.status).toBe(404);
});

test("source route serves the single page under the empty key", async () => {
  const server = await serve(siteWith("", "# One\n"));
  const ok = await fetch(new URL(sourceUrl(""), server.url), {
    headers: ROOT,
  });
  expect(await ok.text()).toBe("# One\n");
});

test("source route refuses a request without a token", async () => {
  const server = await serve(siteWith("p", "# P\n"));
  const url = new URL(sourceUrl("p"), server.url);
  const refused = await fetch(url);
  expect(refused.status).toBe(403);
  const ok = await fetch(url, { headers: ROOT });
  expect(await ok.text()).toBe("# P\n");
});

test("fonts are served under a page path", async () => {
  const server = await serve({ resolve: () => {}, page: () => {} });
  const font = "files/geist-latin-wght-normal.woff2";
  for (const at of ["", "p/"]) {
    const res = await fetch(`${server.url}${at}${font}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("font/woff2");
  }
});

test("favicon is served", async () => {
  const server = await serve({ resolve: () => {}, page: () => {} });
  const res = await fetch(`${server.url}favicon.ico`);
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("image/x-icon");
  const body = await res.arrayBuffer();
  expect(body.byteLength).toBeGreaterThan(0);
});
