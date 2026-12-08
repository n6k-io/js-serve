import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { SRC_DIR } from "./paths";
import { ROOT, TEST_AUTH } from "./auth-kit";
import {
  startServer,
  type ServeOptions,
  type ServedPage,
  type Server,
} from "./server";

let dir: string;
let page: ServedPage;
const servers: Server[] = [];

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), "n6k-ssr-"));
  const file = path.join(dir, "hello.mdx");
  writeFileSync(file, `# Hello SSR\n\n<Table data="db.t" />\n`);
  page = {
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
});

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.stop()));
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function serve(options: Partial<ServeOptions> = {}): Promise<Server> {
  const server = await startServer(
    {
      resolve: () => ({ kind: "page", page, rest: "/" }),
      page: (key) => (key === "" ? page : undefined),
    },
    {
      hostname: "127.0.0.1",
      port: 0,
      origins: [],
      auth: TEST_AUTH,
      ...options,
    },
  );
  servers.push(server);
  return server;
}

const get = (url: string) =>
  fetch(url, { headers: ROOT }).then((r) => r.text());

const rootOf = (html: string) =>
  html.slice(
    html.indexOf(`<div id="root">`),
    html.indexOf("<script", html.indexOf(`<div id="root">`)),
  );

test("renders the page into #root with its CSS inlined", async () => {
  const server = await serve();
  const html = await get(server.url);
  expect(rootOf(html)).toContain("Hello SSR");
  expect(html).toMatch(/<style data-n6k-ssr>[^<]*\.flex\b/);
}, 60_000);

test("renders the view the query string asks for", async () => {
  const server = await serve();
  const html = await get(`${server.url}?view=source`);
  expect(rootOf(html)).toContain("<header");
  expect(rootOf(html)).not.toContain("Hello SSR");
}, 60_000);

test("--no-ssr serves an empty #root", async () => {
  const server = await serve({ ssr: false });
  const html = await get(server.url);
  expect(html).toContain(`<div id="root"></div>`);
  expect(html).not.toContain("data-n6k-ssr");
}, 60_000);
