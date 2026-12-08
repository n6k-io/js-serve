import { rmSync } from "node:fs";
import { afterEach, expect, test } from "bun:test";
import { OidcError, protectedResourceUrl } from "./oidc-grants";
import {
  REDIRECT,
  dirs,
  fakeIdp,
  harness,
  jwt,
  servers,
  signIn,
} from "./oidc-kit";

afterEach(() => {
  for (const s of servers.splice(0)) s.stop(true);
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

test("protectedResourceUrl maps ws/wss to http/https on the same host", () => {
  expect(protectedResourceUrl("ws://h:8080/ws")).toBe(
    "http://h:8080/.well-known/oauth-protected-resource",
  );
  expect(protectedResourceUrl("wss://h/x/ws")).toBe(
    "https://h/.well-known/oauth-protected-resource",
  );
});

test("a server without protected-resource metadata offers no sign-in", async () => {
  const plain = Bun.serve({
    port: 0,
    fetch: () => new Response("", { status: 404 }),
  });
  servers.push(plain);
  const h = harness();
  expect(await h.logins.status(`ws://localhost:${plain.port}/ws`)).toBe(
    undefined,
  );
});

test("sign-in sends PKCE and state, then stores an n6k_refresh secret", async () => {
  const idp = fakeIdp({
    codeReplies: [
      {
        access_token: jwt({ preferred_username: "maya" }),
        refresh_token: "r1",
        expires_in: 300,
      },
    ],
  });
  const h = harness();
  expect(await h.logins.status(idp.ws)).toEqual({
    issuer: idp.issuer,
    signedIn: false,
  });
  const { url, user } = await signIn(h, idp);

  expect(url.origin + url.pathname).toBe(
    `http://localhost:${new URL(idp.issuer).port}/auth`,
  );
  const params = Object.fromEntries(url.searchParams);
  expect(params).toMatchObject({
    response_type: "code",
    client_id: "n6k-cli",
    redirect_uri: REDIRECT,
    scope: "openid offline_access",
    code_challenge_method: "S256",
  });
  const exchange = idp.requests[0]!;
  expect(exchange).toMatchObject({
    grant_type: "authorization_code",
    code: "the-code",
    redirect_uri: REDIRECT,
    client_id: "n6k-cli",
  });
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(exchange.code_verifier),
  );
  expect(Buffer.from(digest).toString("base64url")).toBe(
    params.code_challenge!,
  );

  expect(user).toEqual({ user: "maya", returnTo: undefined });
  const name = `n6kd_login_localhost_${new URL(idp.ws).port}`;
  expect(await h.saved.names()).toEqual([name]);
  expect(await h.logins.status(idp.ws)).toEqual({
    issuer: idp.issuer,
    signedIn: true,
  });
  expect(h.logs).toEqual([
    `signed in to ${idp.issuer} as maya; stored ${name} for ${idp.scope}`,
  ]);
});

test("each server on an issuer needs its own sign-in", async () => {
  const idp = fakeIdp({
    codeReplies: [{ access_token: "a1", refresh_token: "r1", expires_in: 300 }],
  });
  const other = Bun.serve({
    port: 0,
    fetch: (req) =>
      new URL(req.url).pathname === "/.well-known/oauth-protected-resource"
        ? fetch(
            `${idp.ws.replace("ws:", "http:").replace("/ws", "")}/.well-known/oauth-protected-resource`,
          )
        : new Response("not found", { status: 404 }),
  });
  servers.push(other);
  const h = harness();
  await signIn(h, idp);
  expect(await h.logins.status(`ws://localhost:${other.port}/ws`)).toEqual({
    issuer: idp.issuer,
    signedIn: false,
  });
});

test("a token reply without a refresh token stores nothing", async () => {
  const idp = fakeIdp({ codeReplies: [{ access_token: "a1" }] });
  const h = harness();
  await expect(signIn(h, idp)).rejects.toThrow("returned no refresh token");
  expect(await h.saved.names()).toEqual([]);
});

test("logout drops every stored login", async () => {
  const idp = fakeIdp({
    codeReplies: [{ access_token: "a1", refresh_token: "r1", expires_in: 300 }],
  });
  const h = harness();
  await signIn(h, idp);
  await h.logins.logout();
  expect(await h.saved.names()).toEqual([]);
});

test("an unknown or reused state is refused", async () => {
  const idp = fakeIdp({
    codeReplies: [{ access_token: "a1", refresh_token: "r1", expires_in: 300 }],
  });
  const h = harness();
  await expect(h.logins.complete("nope", "c")).rejects.toBeInstanceOf(
    OidcError,
  );
  const { state } = await signIn(h, idp);
  await expect(h.logins.complete(state, "c")).rejects.toThrow(
    "unknown or expired",
  );
});

test("returnTo comes back from the callback, and only to loopback", async () => {
  const idp = fakeIdp({
    codeReplies: [{ access_token: "a1", refresh_token: "r1", expires_in: 300 }],
  });
  const h = harness();
  await expect(
    h.logins.start(idp.ws, REDIRECT, "https://evil.example/x"),
  ).rejects.toThrow("not a loopback URL");
  const url = new URL(
    await h.logins.start(idp.ws, REDIRECT, "http://127.0.0.1:3000/?a=1"),
  );
  const done = await h.logins.complete(url.searchParams.get("state")!, "c");
  expect(done.returnTo).toBe("http://127.0.0.1:3000/?a=1");
});

test("an expired sign-in is refused", async () => {
  const idp = fakeIdp({});
  const h = harness();
  const url = new URL(await h.logins.start(idp.ws, REDIRECT));
  h.advance(11 * 60_000);
  await expect(
    h.logins.complete(url.searchParams.get("state")!, "c"),
  ).rejects.toThrow("unknown or expired");
});

test("an issuer without an authorization endpoint fails", async () => {
  const idp = fakeIdp({ authorizationEndpoint: false });
  const h = harness();
  await expect(h.logins.start(idp.ws, REDIRECT)).rejects.toThrow(
    "missing authorization_endpoint",
  );
});
