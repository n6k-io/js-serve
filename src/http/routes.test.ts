import os from "node:os";
import path from "node:path";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Subprocess } from "bun";
import { ROOT, TEST_AUTH } from "../auth/kit";
import { homeEnv, listening, tempHome } from "../mcp/harness";
import { CONTROL_PREFIX } from "../page-server/lock";
import { RELOAD_EVENT } from "../request";
import {
  startServer,
  type ServeOptions,
  type ServedPage,
  type Server,
  type Site,
} from "./server";
import {
  serveAuth,
  serveCallback,
  serveLogin,
  serveLogout,
  signInsNeeded,
} from "../auth/sign-in-route";
import type { ServerData } from "../data/server-data";
import { fakeRes } from "../test-kit";
import { clientEntry, readClientEntries } from "./client-route";
import { builtRender } from "./site-route";
import { DEFAULT_LAYOUT } from "../paths";

const CLI = path.join(import.meta.dir, "..", "cli.ts");
const BASE = "http://127.0.0.1/";
const allowed = () => false;

const options = (o: Partial<ServeOptions> = {}): ServeOptions => ({
  hostname: "127.0.0.1",
  port: 0,
  origins: [],
  ...o,
});

test("auth/<host> redirects to the issuer for that host", async () => {
  const opts = options({
    loginHost: async (host) => {
      if (host !== "localhost:53707") throw new Error(`no sign-in for ${host}`);
      return "https://issuer.example/auth?state=s";
    },
  });
  const ok = fakeRes();
  await serveAuth(opts, ok, new URL("_n6k/auth/localhost:53707", BASE));
  expect(ok.status).toBe(303);
  expect(ok.headers.location).toBe("https://issuer.example/auth?state=s");
  const unknown = fakeRes();
  await serveAuth(opts, unknown, new URL("_n6k/auth/other:1", BASE));
  expect(unknown.status).toBe(502);
});

test("login passes returnTo, callback redirects back to it", async () => {
  const seen: (string | undefined)[][] = [];
  const opts = options({
    login: async (alias, page, returnTo) => {
      seen.push([alias, page, returnTo]);
      return "https://issuer.example/auth?state=s";
    },
    callback: async (params) => {
      if (params.get("code") === "bad") throw new Error("bad code");
      return params.get("code") === "back"
        ? { user: "maya", returnTo: "http://127.0.0.1:3000/" }
        : { user: "maya" };
    },
  });

  const login = fakeRes();
  const returnTo = encodeURIComponent("http://127.0.0.1:3000/");
  await serveLogin(
    opts,
    login,
    new URL(`_n6k/login/nyc?page=p&returnTo=${returnTo}`, BASE),
    allowed,
  );
  expect(login.status).toBe(303);
  expect(login.headers.location).toBe("https://issuer.example/auth?state=s");
  expect(seen).toEqual([["nyc", "p", "http://127.0.0.1:3000/"]]);

  const callback = async (code: string) => {
    const res = fakeRes();
    await serveCallback(
      opts,
      builtRender(readClientEntries()),
      res,
      new URL(`_n6k/callback?code=${code}`, BASE),
    );
    return res;
  };
  const back = await callback("back");
  expect(back.status).toBe(303);
  expect(back.headers.location).toBe("http://127.0.0.1:3000/");
  const stay = await callback("ok");
  expect(stay.status).toBe(200);
  expect(await stay.body()).toContain("maya");
  const bad = await callback("bad");
  expect(bad.status).toBe(400);
});

test("logout route signs out on POST only", async () => {
  let calls = 0;
  const opts = options({
    logout: async () => {
      calls++;
    },
  });
  const logout = async (method: string) => {
    const res = fakeRes();
    await serveLogout(opts, { method } as IncomingMessage, res, allowed);
    return res.status;
  };
  expect(await logout("GET")).toBe(405);
  expect(calls).toBe(0);
  expect(await logout("POST")).toBe(200);
  expect(calls).toBe(1);
});

const lookup = (signIn: Record<string, string>): ServerData => ({
  engineFor: async () => ({ engine: undefined, failures: {}, signIn }),
  stop: () => {},
});

test("a page that needs sign-in asks for one login per server", async () => {
  const signIns = await signInsNeeded(
    lookup({
      a: "http://idp/one",
      b: "http://idp/one",
      c: "http://idp/two",
      keyed: "http://idp/keyed",
    }),
    "p",
    {
      data: {
        a: "ws://one/ws",
        b: "ws://one/ws",
        c: "ws://two/ws",
        in: "ws://in/ws",
        keyed: "ws://keyed/ws",
      },
      tokens: { a: "", b: "", c: "", in: "", keyed: "k" },
    },
  );
  expect(signIns.map((s) => s.issuer).toSorted()).toEqual([
    "http://idp/one",
    "http://idp/two",
  ]);
});

test("a source that fails without needing sign-in asks for none", async () => {
  const signIns = await signInsNeeded(lookup({}), "p", {
    data: { a: "ws://down/ws" },
    tokens: { a: "" },
  });
  expect(signIns).toEqual([]);
});

const dir = mkdtempSync(path.join(os.tmpdir(), "n6k-routes-"));
const home = tempHome();
let server: Server;
let pages: Subprocess | undefined;
let pagesUrl: string;

function gatedSite(): Site {
  const file = path.join(dir, "p.mdx");
  writeFileSync(file, "# P\n");
  const page: ServedPage = {
    key: "p",
    file,
    layout: DEFAULT_LAYOUT,
    layoutProps: { page: "p", source: "/_n6k/source/p" },
    title: "P",
    dataSources: () => ({ data: {}, tokens: {} }),
  };
  return {
    resolve: (pathname) =>
      pathname === "/" ? { kind: "page", page, rest: "/" } : undefined,
    page: (key) => (key === "p" ? page : undefined),
    list: () => ["p"],
  };
}

beforeAll(async () => {
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  pagesUrl = `http://127.0.0.1:${port}/`;
  pages = Bun.spawn(
    ["bun", CLI, "pages", "--control", "--pages-dir", dir, "--port", `${port}`],
    { env: homeEnv(home), stdout: "ignore", stderr: "ignore" },
  );
  [server] = await Promise.all([
    startServer(gatedSite(), {
      hostname: "127.0.0.1",
      port: 0,
      origins: ["*"],
      auth: TEST_AUTH,
      ssr: false,
      signIn: () => Promise.resolve(undefined),
      login: async () => "https://issuer.example/auth",
      callback: async () => ({ user: "maya" }),
      logout: async () => {},
    }),
    listening(pagesUrl, 30_000),
  ]);
}, 60_000);

afterAll(async () => {
  pages?.kill();
  await pages?.exited;
  await server?.stop();
  rmSync(dir, { recursive: true, force: true });
  rmSync(home, { recursive: true, force: true });
});

const ROUTES: [string, RequestInit, number][] = [
  ["", {}, 200],
  ["_n6k/page/p", {}, 200],
  ["_n6k/query/p", { method: "POST", body: "select 1" }, 503],
  ["_n6k/status/p", {}, 200],
  ["_n6k/sign-in/p", {}, 200],
  ["_n6k/source/p", {}, 200],
  ["_n6k/events/p", {}, 200],
  ["_n6k/css/p", {}, 200],
  ["_n6k/login/a?page=p", {}, 303],
  ["_n6k/logout", { method: "POST" }, 200],
  ["_n6k/panel-log", { method: "POST", body: "{}" }, 200],
  ["_n6k/access-token/p/a", {}, 404],
];

const status = (route: string, init: RequestInit) =>
  fetch(server.url + route, { redirect: "manual", ...init }).then(async (r) => {
    await r.body?.cancel();
    return [route, r.status];
  });

test("routes that carry the user's data refuse a request without a token", async () => {
  for (const [route, init, ok] of ROUTES) {
    expect(await status(route, init)).toEqual([route, 403]);
    expect(await status(route, { ...init, headers: ROOT })).toEqual([
      route,
      ok,
    ]);
  }
});

test("a page token opens only its own page", async () => {
  const own = { "x-n6k-token": TEST_AUTH.pageToken("p") };
  const other = { "x-n6k-token": TEST_AUTH.pageToken("q") };
  for (const [route, init, ok] of ROUTES) {
    expect(await status(route, { ...init, headers: own })).toEqual([route, ok]);
    if (route !== "_n6k/logout" && route !== "_n6k/panel-log")
      expect(await status(route, { ...init, headers: other })).toEqual([
        route,
        403,
      ]);
  }
  const forged = { "x-n6k-token": `${TEST_AUTH.pageToken("p")}x` };
  expect(await status("_n6k/status/p", { headers: forged })).toEqual([
    "_n6k/status/p",
    403,
  ]);
});

test("a page's document is cross-origin isolated, so its DuckDB can run in the browser", async () => {
  const res = await fetch(server.url, { headers: ROOT });
  await res.body?.cancel();
  expect(res.status).toBe(200);
  expect(res.headers.get("cross-origin-opener-policy")).toBe("same-origin");
  expect(res.headers.get("cross-origin-embedder-policy")).toBe("require-corp");
});

test("a page's event stream carries a reload of that page", async () => {
  const res = await fetch(`${server.url}_n6k/events/p`, { headers: ROOT });
  expect(res.headers.get("content-type")).toBe("text/event-stream");
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  server.reload("p");
  const { value } = await reader.read();
  expect(value).toBe(`event: ${RELOAD_EVENT}\ndata: \n\n`);
  await reader.cancel();
});

test("the sign-in callback and the built client answer without a token", async () => {
  expect(await status("_n6k/callback?code=x", {})).toEqual([
    "_n6k/callback?code=x",
    200,
  ]);
  const entry = clientEntry(readClientEntries(), DEFAULT_LAYOUT).slice(1);
  expect(await status(entry, {})).toEqual([entry, 200]);
});

test("the page server's control routes refuse a request without the control token", async () => {
  const pagesRoute = new URL(`${CONTROL_PREFIX}pages`, pagesUrl);
  const bare = await fetch(pagesRoute);
  expect(bare.status).toBe(403);
  const page = { "x-n6k-token": TEST_AUTH.pageToken("p") };
  const paged = await fetch(pagesRoute, { headers: page });
  expect(paged.status).toBe(403);
});
