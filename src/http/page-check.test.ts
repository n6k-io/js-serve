import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ROOT, TEST_AUTH } from "../auth/kit";
import { PageStore } from "../page-server/store";
import { DEFAULT_LAYOUT } from "../paths";
import { PAGE_PREFIX } from "../request";
import { startServer, type ServedPage, type Server } from "./server";

let dir: string;
let store: PageStore;
let server: Server;

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "n6k-page-check-"));
  store = new PageStore(
    path.join(dir, "pages"),
    DEFAULT_LAYOUT,
    () => {},
    () => ({ data: { db: "ws://127.0.0.1:1/ws" }, tokens: { db: "" } }),
  );
  server = await startServer(store, {
    hostname: "127.0.0.1",
    port: 0,
    origins: [],
    auth: TEST_AUTH,
  });
}, 60_000);

afterAll(async () => {
  await server.stop();
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

let next = 0;
const set = (mdx: string): Promise<ServedPage> => store.set(`p${next++}`, mdx);

const get = (pathname: string) =>
  fetch(new URL(pathname, server.url), { headers: ROOT });

test("the frontmatter title names the page and marks it current in the nav", async () => {
  const page = await set("---\ntitle: Weekly two\n---\n# two\n");
  const res = await get(`/${page.key}/`);
  const html = await res.text();
  expect(html).toContain("<title>Weekly two</title>");
  expect(html).toMatch(/aria-current="page"[^>]*>Weekly two</);
}, 60_000);

test("a page that builds checks without errors", async () => {
  const check = await server.check(await set("# fine\n"));
  expect(check.errors).toEqual([]);
}, 60_000);

test("controls check without errors", async () => {
  const leaf = await set(
    '::Slider[n]{label="N" min=1 max=10 default=5}\n\nValue {n}\n',
  );
  const container = await set(
    [
      ':::Select[month]{default="a"}',
      "<SelectTrigger><SelectValue /></SelectTrigger>",
      '<SelectContent><SelectItem value="a">A</SelectItem></SelectContent>',
      ":::",
      "",
    ].join("\n"),
  );
  for (const page of [leaf, container]) {
    const { errors } = await server.check(page);
    expect(errors).toEqual([]);
  }
}, 60_000);

test("unclosed tags and imports are build errors", async () => {
  for (const mdx of ["<Nope", 'import fs from "node:fs";\n\n# x\n']) {
    const check = await server.check(await set(mdx));
    expect(check.errors.length).toBeGreaterThan(0);
  }
}, 60_000);

test("a component's render error names its part and carries its stacks", async () => {
  const page = await set(
    '<MetricBase label="x" value={0.5} valueFormat="percent-bad-format" />',
  );
  const { errors } = await server.check(page);
  const error = errors.find((e) => e.part === "MetricBase");
  expect(error).toBeDefined();
  expect(error?.componentStack).toBeDefined();
}, 60_000);

test("page JSON lists the page's aliases, not their URLs", async () => {
  const page = await set("# d\n");
  const res = await get(PAGE_PREFIX + page.key);
  expect(res.status).toBe(200);
  const text = await res.text();
  expect((JSON.parse(text) as { aliases: string[] }).aliases).toEqual(["db"]);
  expect(text).not.toContain("ws://127.0.0.1");
}, 60_000);

test("files outside the served roots are not served", async () => {
  const secret = path.join(dir, "secret.txt");
  writeFileSync(secret, "do not serve");
  const res = await get(`/@fs${secret}`);
  expect(res.status).toBe(404);
  expect(await res.text()).not.toContain("do not serve");
}, 60_000);
