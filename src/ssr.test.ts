import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ViteDevServer } from "vite";
import { SRC_DIR } from "./paths";
import { SSR_STYLE_ATTR } from "./request";
import { ROOT, TEST_AUTH } from "./auth-kit";
import { startServer, type ServedPage, type Server, type Site } from "./server";
import { NO_DATA } from "./server-data";
import { serveSite } from "./site-route";
import { shell, withServerRender } from "./ssr";
import { builtModules, viteModules } from "./ssr-modules";
import { fakeRes } from "./test-kit";

const dir = mkdtempSync(path.join(tmpdir(), "n6k-ssr-"));
const file = path.join(dir, "hello.mdx");
writeFileSync(file, `# Hello SSR\n\n<Table data="db.t" />\n`);
const page: ServedPage = {
  title: "hello",
  key: "",
  file,
  layout: path.join(SRC_DIR, "layouts", "default.tsx"),
  layoutProps: { page: "hello", source: "/_n6k/source/" },
  dataSources: () => ({
    data: { db: "ws://127.0.0.1:9/ws" },
    tokens: { db: "" },
  }),
};
const site: Site = {
  resolve: () => ({ kind: "page", page, rest: "/" }),
  page: (key) => (key === "" ? page : undefined),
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
  const vite = {
    transformIndexHtml: async (_url: string, html: string) => html,
  } as unknown as ViteDevServer;
  const res = fakeRes();
  const served = await serveSite(
    vite,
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
  expect(await res.body()).toBe(shell(page));
});

test("dist/ssr renders the same markup as Vite", async () => {
  const render = (load: typeof builtModules) =>
    withServerRender(load, { page, search: "" }, shell(page), NO_DATA);
  const built = await render(builtModules);
  expect(rootOf(built)).toContain("Hello SSR");
  expect(rootOf(built)).toBe(rootOf(await render(viteModules(server.vite))));
}, 60_000);
