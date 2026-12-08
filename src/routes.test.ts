import { afterEach, expect, test } from "bun:test";
import { ROOT, TEST_AUTH } from "./auth-kit";
import { startServer, type ServedPage, type Server, type Site } from "./server";

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.stop()));
});

test("--oidc-login is an unknown option", async () => {
  for (const args of [["pages"], ["page", "x.mdx"]]) {
    const proc = Bun.spawn(
      ["bun", `${import.meta.dir}/cli.ts`, ...args, "--oidc-login"],
      { stdin: "ignore", stdout: "pipe", stderr: "pipe" },
    );
    expect(await proc.exited).toBe(1);
    expect(await new Response(proc.stderr).text()).toContain("unknown option");
  }
});

test("auth/<host> redirects to the issuer for that host, without a token", async () => {
  const site: Site = { resolve: () => {}, page: () => {} };
  const server = await startServer(site, {
    hostname: "127.0.0.1",
    port: 0,
    auth: TEST_AUTH,
    origins: [],
    loginHost: async (host) => {
      if (host !== "localhost:53707") throw new Error(`no sign-in for ${host}`);
      return "https://issuer.example/auth?state=s";
    },
  });
  servers.push(server);

  const ok = await fetch(`${server.url}_n6k/auth/localhost:53707`, {
    redirect: "manual",
  });
  expect(ok.status).toBe(303);
  expect(ok.headers.get("location")).toBe(
    "https://issuer.example/auth?state=s",
  );
  const unknown = await fetch(`${server.url}_n6k/auth/other:1`, {
    redirect: "manual",
  });
  expect(unknown.status).toBe(502);
  expect(await unknown.text()).toContain("no sign-in for other:1");
});

test("login passes returnTo, callback redirects back to it", async () => {
  const site: Site = { resolve: () => {}, page: () => {} };
  const seen: (string | undefined)[][] = [];
  const server = await startServer(site, {
    hostname: "127.0.0.1",
    port: 0,
    auth: TEST_AUTH,
    origins: [],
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
  servers.push(server);

  const login = await fetch(
    `${server.url}_n6k/login/nyc?page=p&returnTo=${encodeURIComponent("http://127.0.0.1:3000/")}`,
    { redirect: "manual", headers: ROOT },
  );
  expect(login.status).toBe(303);
  expect(login.headers.get("location")).toBe(
    "https://issuer.example/auth?state=s",
  );
  expect(seen).toEqual([["nyc", "p", "http://127.0.0.1:3000/"]]);

  const back = await fetch(`${server.url}_n6k/callback?code=back`, {
    redirect: "manual",
  });
  expect(back.status).toBe(303);
  expect(back.headers.get("location")).toBe("http://127.0.0.1:3000/");
  const stay = await fetch(`${server.url}_n6k/callback?code=ok`);
  expect(stay.status).toBe(200);
  expect(await stay.text()).toContain("Signed in as maya");
  const bad = await fetch(`${server.url}_n6k/callback?code=bad`);
  expect(bad.status).toBe(400);
  expect(await bad.text()).toContain("bad code");
});

function gatedSite(): Site {
  const page: ServedPage = {
    key: "p",
    file: "p.mdx",
    layout: "layout.tsx",
    layoutProps: { page: "p", source: "/_n6k/source/p" },
    title: "P",
    dataSources: () => ({
      data: {
        a: "ws://one/ws",
        b: "ws://one/ws",
        down: "ws://down/ws",
        keyed: "ws://keyed/ws",
      },
      tokens: { a: "", b: "", down: "", keyed: "k" },
    }),
  };
  return {
    resolve: (pathname) =>
      pathname === "/" ? { kind: "page", page, rest: "/" } : undefined,
    page: (key) => (key === "p" ? page : undefined),
  };
}

test("a page that needs sign-in is replaced by one login per server", async () => {
  const server = await startServer(gatedSite(), {
    hostname: "127.0.0.1",
    port: 0,
    auth: TEST_AUTH,
    origins: [],
    ssr: false,
    signIn: (url) =>
      url === "ws://down/ws"
        ? Promise.reject(new Error("unreachable"))
        : Promise.resolve({
            issuer: "http://idp/realms/contoso",
            signedIn: false,
          }),
  });
  servers.push(server);

  const res = await fetch(server.url, { headers: ROOT });
  expect(res.status).toBe(200);
  const html = await res.text();
  expect(html).not.toContain('<div id="root">');
  expect(html.match(/Sign in to contoso/g)).toHaveLength(1);
  expect(html).toContain(
    `/_n6k/login/a?page=p&amp;returnTo=${encodeURIComponent(server.url)}`,
  );

  const signIns = await fetch(`${server.url}_n6k/sign-in/p`, {
    headers: ROOT,
  });
  expect(await signIns.json()).toEqual([
    { issuer: "http://idp/realms/contoso", alias: "a" },
  ]);
});

test("an unreachable source does not hold the page back", async () => {
  const server = await startServer(gatedSite(), {
    hostname: "127.0.0.1",
    port: 0,
    auth: TEST_AUTH,
    origins: [],
    ssr: false,
    signIn: () => Promise.reject(new Error("unreachable")),
  });
  servers.push(server);
  const res = await fetch(server.url, { headers: ROOT });
  expect(await res.text()).toContain('<div id="root">');
});

test("logout route signs out on POST only", async () => {
  const site: Site = { resolve: () => {}, page: () => {} };
  let calls = 0;
  const server = await startServer(site, {
    hostname: "127.0.0.1",
    port: 0,
    auth: TEST_AUTH,
    origins: [],
    logout: async () => {
      calls++;
    },
  });
  servers.push(server);
  const get = await fetch(`${server.url}_n6k/logout`, { headers: ROOT });
  expect(get.status).toBe(405);
  const post = await fetch(`${server.url}_n6k/logout`, {
    method: "POST",
    headers: ROOT,
  });
  expect(post.status).toBe(200);
  expect(calls).toBe(1);
});

const ROUTES: [string, RequestInit][] = [
  ["", {}],
  ["_n6k/page/p", {}],
  ["_n6k/query/p", { method: "POST", body: "select 1" }],
  ["_n6k/status/p", {}],
  ["_n6k/sign-in/p", {}],
  ["_n6k/source/p", {}],
  ["_n6k/login/a?page=p", {}],
  ["_n6k/logout", { method: "POST" }],
];

async function gated(): Promise<Server> {
  const server = await startServer(gatedSite(), {
    hostname: "127.0.0.1",
    port: 0,
    origins: ["*"],
    auth: TEST_AUTH,
    ssr: false,
    signIn: () => Promise.resolve(undefined),
    logout: async () => {},
  });
  servers.push(server);
  return server;
}

const status = (server: Server, route: string, init: RequestInit) =>
  fetch(server.url + route, { redirect: "manual", ...init }).then((r) => [
    route,
    r.status,
  ]);

test("routes that carry the user's data refuse a request without a token", async () => {
  const server = await gated();
  for (const [route, init] of ROUTES) {
    expect(await status(server, route, init)).toEqual([route, 403]);
    expect(await status(server, route, { ...init, headers: ROOT })).not.toEqual(
      [route, 403],
    );
  }
});

test("a page token opens only its own page", async () => {
  const server = await gated();
  const own = { "x-n6k-token": TEST_AUTH.pageToken("p") };
  const other = { "x-n6k-token": TEST_AUTH.pageToken("q") };
  for (const [route, init] of ROUTES) {
    expect(await status(server, route, { ...init, headers: own })).not.toEqual([
      route,
      403,
    ]);
    if (route !== "_n6k/logout")
      expect(await status(server, route, { ...init, headers: other })).toEqual([
        route,
        403,
      ]);
  }
  const forged = { "x-n6k-token": `${TEST_AUTH.pageToken("p")}x` };
  expect(await status(server, "_n6k/status/p", { headers: forged })).toEqual([
    "_n6k/status/p",
    403,
  ]);
});

test("a ?token= navigation is traded for a session cookie", async () => {
  const server = await gated();
  const opened = await fetch(`${server.url}?token=${TEST_AUTH.root}`, {
    redirect: "manual",
  });
  expect(opened.status).toBe(303);
  expect(opened.headers.get("location")).toBe("/");
  const cookie = opened.headers.get("set-cookie") ?? "";
  expect(cookie).toContain("HttpOnly");
  expect(cookie).toContain("SameSite=Strict");
  const session = cookie.split(";", 1)[0]!;
  const page = await fetch(server.url, { headers: { cookie: session } });
  expect(page.status).toBe(200);
  const stale = await fetch(server.url, {
    headers: { cookie: `${session}x` },
  });
  expect(stale.status).toBe(403);
});

test("a page token's cookie opens only that page", async () => {
  const server = await gated();
  const opened = await fetch(
    `${server.url}?token=${TEST_AUTH.pageToken("p")}`,
    { redirect: "manual" },
  );
  expect(opened.status).toBe(303);
  const cookie = (opened.headers.get("set-cookie") ?? "").split(";", 1)[0]!;
  expect(cookie).not.toContain("n6k_session_");
  const headers = { cookie };
  expect(await status(server, "", { headers })).toEqual(["", 200]);
  expect(await status(server, "_n6k/status/p", { headers })).toEqual([
    "_n6k/status/p",
    200,
  ]);
  expect(await status(server, "_n6k/status/q", { headers })).toEqual([
    "_n6k/status/q",
    403,
  ]);
});

test("the sign-in callback and Vite's modules answer without a token", async () => {
  const server = await gated();
  const callback = await fetch(`${server.url}_n6k/callback?code=x`);
  expect(callback.status).not.toBe(403);
  const client = await fetch(`${server.url}@vite/client`);
  expect(client.status).toBe(200);
});
