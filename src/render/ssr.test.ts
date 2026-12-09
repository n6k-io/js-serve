import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { RENDER_DIR } from "../paths";
import { PAGE_KEY_META, SSR_STYLE_ATTR } from "../request";
import { ROOT, TEST_AUTH } from "../auth/kit";
import {
  startServer,
  type ServedPage,
  type Server,
  type Site,
} from "../http/server";
import { NO_DATA } from "../data/server-data";
import { builtRender, pageShell, serveSite } from "../http/site-route";
import { readClientEntries } from "../http/client-route";
import { fakeRes } from "../test-kit";

const dir = mkdtempSync(path.join(tmpdir(), "n6k-ssr-"));
const file = path.join(dir, "hello.mdx");
writeFileSync(file, `# Hello SSR\n\n<Table data="db.t" />\n`);
const page: ServedPage = {
  title: "hello",
  key: "",
  file,
  layout: path.join(RENDER_DIR, "layouts", "default.tsx"),
  layoutProps: { page: "hello", source: "/_n6k/source/" },
  dataSources: () => ({
    data: { db: "ws://127.0.0.1:9/ws" },
    tokens: { db: "" },
  }),
};
const site: Site = {
  resolve: (pathname) =>
    pathname === "/" ? { kind: "page", page, rest: "/" } : undefined,
  page: (key) => (key === "" ? page : undefined),
  list: () => [""],
};

let server: Server;

beforeAll(async () => {
  server = await startServer(site, {
    hostname: "127.0.0.1",
    port: 0,
    origins: [],
    auth: TEST_AUTH,
  });
}, 60_000);

afterAll(async () => {
  await server?.stop();
  rmSync(dir, { recursive: true, force: true });
});

const get = (url: string) =>
  fetch(url, { headers: ROOT }).then((r) => r.text());

const rootOf = (html: string) =>
  html.slice(
    html.indexOf(`<div id="root">`),
    html.indexOf("<script", html.indexOf(`<div id="root">`)),
  );

test("renders the page into #root with its CSS inlined", async () => {
  const html = await get(server.url);
  expect(rootOf(html)).toContain("Hello SSR");
  const css = new RegExp(
    String.raw`<style ${SSR_STYLE_ATTR}>([\s\S]*?)</style>`,
  ).exec(html);
  expect(css?.[1]?.trim()).toBeTruthy();
}, 60_000);

test("renders the view the query string asks for", async () => {
  const html = await get(`${server.url}?view=source`);
  expect(rootOf(html)).not.toBe("");
  expect(rootOf(html)).not.toContain("Hello SSR");
}, 60_000);

test("--no-ssr serves the page's shell", async () => {
  const render = builtRender(readClientEntries());
  const res = fakeRes();
  const served = await serveSite(
    render,
    site,
    {
      hostname: "127.0.0.1",
      port: 0,
      origins: [],
      auth: TEST_AUTH,
      ssr: false,
    },
    res,
    new URL("http://127.0.0.1/"),
    () => false,
    NO_DATA,
    1,
  );
  expect(served).toBe(true);
  expect(res.status).toBe(200);
  expect(await res.body()).toBe(await pageShell(render, page));
});

const stylesheets = (html: string) =>
  [...html.matchAll(/<link [^>]*rel="stylesheet"[^>]*href="([^"]+)"/g)].map(
    (m) => m[1]!,
  );

test("built and Vite pages link the root CSS once, and name the page", async () => {
  const dev = await startServer(site, {
    hostname: "127.0.0.1",
    port: 0,
    origins: [],
    auth: TEST_AUTH,
    dev: true,
  });
  try {
    for (const [url, root] of [
      [server.url, /^\/_n6k\/client\/assets\/globals-[\w-]+\.css$/],
      [dev.url, /^\/src\/render\/globals\.css$/],
    ] as const) {
      const html = await get(url);
      expect(html).toContain(`<meta name="${PAGE_KEY_META}" content="" />`);
      const links = stylesheets(html);
      expect(links).toHaveLength(1);
      expect(links[0]).toMatch(root);
      const res = await fetch(new URL(links[0]!, url), {
        headers: { ...ROOT, Accept: "text/css" },
      });
      expect(res.headers.get("content-type")).toStartWith("text/css");
      const css = await res.text();
      expect(css).toContain(".sticky");
      expect(css).toContain(".n6k-source");
    }
  } finally {
    await dev.stop();
  }
}, 60_000);

test("dist/ssr renders the same markup as Vite", async () => {
  const dev = await startServer(site, {
    hostname: "127.0.0.1",
    port: 0,
    origins: [],
    auth: TEST_AUTH,
    dev: true,
  });
  try {
    const [built, vite] = await Promise.all([get(server.url), get(dev.url)]);
    expect(rootOf(built)).toContain("Hello SSR");
    expect(rootOf(built)).toBe(rootOf(vite));
  } finally {
    await dev.stop();
  }
}, 60_000);
