import { afterAll, afterEach, expect, test } from "bun:test";
import { DataConnections, type LoginHooks } from "./connections";
import { nativeOrReason } from "../native";
import { discover, offersSignIn } from "../auth/oidc-grants";
import { fakeIdp, servers } from "../auth/oidc-kit";
import { QUIET } from "../test-kit";

const opened: DataConnections[] = [];
afterEach(() => {
  for (const c of opened.splice(0)) c.stop();
});
afterAll(() => {
  for (const s of servers.splice(0)) void s.stop(true);
});

function connections(hooks: Partial<LoginHooks>) {
  const c = new DataConnections(nativeOrReason(QUIET), QUIET, {
    token: async () => {},
    forget: () => {},
    signInLink: async () => "https://sign.in/link",
    logout: async () => [],
    issuer: (url) => discover(url).then((d) => d?.issuer),
    offersSignIn,
    ...hooks,
  });
  opened.push(c);
  return c;
}

async function closedPortWs(): Promise<string> {
  const s = Bun.serve({ port: 0, fetch: () => new Response() });
  const ws = `ws://localhost:${s.port}/ws`;
  await s.stop(true);
  return ws;
}

test("a server that offers sign-in, with no login saved, needs a sign-in before any dial", async () => {
  const idp = fakeIdp({});
  const c = connections({});
  await expect(c.connect("ds", idp.ws)).rejects.toThrow("needs a sign-in");
  expect(c.serverState("ds")).toMatchObject({
    kind: "needs-sign-in",
    issuer: idp.issuer,
  });
  const [row] = await c.rows(
    "SELECT count(*)::INT AS n FROM n6k_connections()",
  );
  expect(row!.n).toBe(0);
  await expect(c.connect("ds", idp.ws)).rejects.toThrow("https://sign.in/link");
});

test("a dial refused by a server that is up and offers sign-in needs a sign-in, with its reason", async () => {
  const idp = fakeIdp({});
  const c = connections({ token: async () => "tok" });
  const err = await c.connect("ds", idp.ws).then(() => "connected", String);
  expect(err).toContain("needs a sign-in");
  expect(err).toContain("refused the connection");
  expect(c.serverState("ds")?.kind).toBe("needs-sign-in");
});

test("a closed port is unreachable", async () => {
  const ws = await closedPortWs();
  const c = connections({ token: async () => "tok" });
  await expect(c.connect("ds", ws)).rejects.toThrow(`connect to ${ws} failed`);
  expect(c.serverState("ds")?.kind).toBe("unreachable");
});

test("a server known to offer sign-in, now down, is unreachable", async () => {
  const ws = await closedPortWs();
  const c = connections({
    token: async () => "tok",
    issuer: async () => "https://cached/realm",
  });
  await expect(c.connect("ds", ws)).rejects.toThrow(`connect to ${ws} failed`);
  expect(c.serverState("ds")?.kind).toBe("unreachable");
});
