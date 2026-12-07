import { afterEach, expect, test } from "bun:test";
import { startServer, type ServedPage, type Server, type Site } from "./server";

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => s.stop()));
});

test("--oidc-login is an unknown option", async () => {
  for (const args of [
    ["site", "x.yml"],
    ["page", "x.mdx"],
  ]) {
    const proc = Bun.spawn(
      ["bun", `${import.meta.dir}/cli.ts`, ...args, "--oidc-login"],
      { stdin: "ignore", stdout: "pipe", stderr: "pipe" },
    );
    expect(await proc.exited).toBe(1);
    expect(await new Response(proc.stderr).text()).toContain("unknown option");
  }
});

test("login passes returnTo, callback redirects back to it", async () => {
  const site: Site = { resolve: () => {}, page: () => {} };
  const seen: (string | undefined)[][] = [];
  const server = await startServer(site, {
    hostname: "127.0.0.1",
    port: 0,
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
    { redirect: "manual" },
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
    rootProps: () => ({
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

  const res = await fetch(server.url);
  expect(res.status).toBe(200);
  const html = await res.text();
  expect(html).not.toContain('<div id="root">');
  expect(html.match(/Sign in to contoso/g)).toHaveLength(1);
  expect(html).toContain(
    `/_n6k/login/a?page=p&amp;returnTo=${encodeURIComponent(server.url)}`,
  );

  const signIns = await fetch(`${server.url}_n6k/sign-in/p`);
  expect(await signIns.json()).toEqual([
    { issuer: "http://idp/realms/contoso", alias: "a" },
  ]);
});

test("an unreachable source does not hold the page back", async () => {
  const server = await startServer(gatedSite(), {
    hostname: "127.0.0.1",
    port: 0,
    origins: [],
    ssr: false,
    signIn: () => Promise.reject(new Error("unreachable")),
  });
  servers.push(server);
  const res = await fetch(server.url);
  expect(await res.text()).toContain('<div id="root">');
});

test("logout route signs out on POST only", async () => {
  const site: Site = { resolve: () => {}, page: () => {} };
  let calls = 0;
  const server = await startServer(site, {
    hostname: "127.0.0.1",
    port: 0,
    origins: [],
    logout: async () => {
      calls++;
    },
  });
  servers.push(server);
  const get = await fetch(`${server.url}_n6k/logout`);
  expect(get.status).toBe(405);
  const post = await fetch(`${server.url}_n6k/logout`, { method: "POST" });
  expect(post.status).toBe(200);
  expect(calls).toBe(1);
});

const CROSS_SITE = { "sec-fetch-site": "cross-site", "sec-fetch-mode": "cors" };

test("data routes refuse another site's page unless it sends the view key", async () => {
  const server = await startServer(gatedSite(), {
    hostname: "127.0.0.1",
    port: 0,
    origins: ["*"],
    ssr: false,
    viewKey: "vk",
    signIn: () => Promise.resolve(undefined),
    logout: async () => {},
  });
  servers.push(server);
  const routes: [string, RequestInit][] = [
    ["_n6k/query/p", { method: "POST", body: "select 1" }],
    ["_n6k/status/p", {}],
    ["_n6k/sign-in/p", {}],
    ["_n6k/source/p", {}],
    ["_n6k/logout", { method: "POST" }],
  ];
  for (const [route, init] of routes) {
    const refused = await fetch(server.url + route, {
      ...init,
      headers: CROSS_SITE,
    });
    expect([route, refused.status]).toEqual([route, 403]);
    const keyed = await fetch(server.url + route, {
      ...init,
      headers: { ...CROSS_SITE, "x-n6k-view-key": "vk" },
    });
    expect([route, keyed.status]).not.toEqual([route, 403]);
  }
  const wrongKey = await fetch(`${server.url}_n6k/status/p`, {
    headers: { ...CROSS_SITE, "x-n6k-view-key": "nope" },
  });
  expect(wrongKey.status).toBe(403);
});

test("a navigation from another site still opens the page", async () => {
  const server = await startServer(gatedSite(), {
    hostname: "127.0.0.1",
    port: 0,
    origins: [],
    ssr: false,
    signIn: () => Promise.resolve(undefined),
  });
  servers.push(server);
  const res = await fetch(server.url, {
    headers: { "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate" },
  });
  expect(res.status).toBe(200);
  const read = await fetch(server.url, { headers: CROSS_SITE });
  expect(read.status).toBe(403);
});
