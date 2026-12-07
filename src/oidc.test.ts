import { afterEach, expect, test } from "bun:test";
import { OidcError, SignInRequired, protectedResourceUrl } from "./oidc";
import { REDIRECT, fakeIdp, harness, jwt, servers, signIn } from "./oidc-kit";

afterEach(() => {
  for (const s of servers.splice(0)) s.stop(true);
});

test("protectedResourceUrl maps ws/wss to http/https on the same host", () => {
  expect(protectedResourceUrl("ws://h:8080/ws")).toBe(
    "http://h:8080/.well-known/oauth-protected-resource",
  );
  expect(protectedResourceUrl("wss://h/x/ws")).toBe(
    "https://h/.well-known/oauth-protected-resource",
  );
});

test("a server without protected-resource metadata needs no token", async () => {
  const plain = Bun.serve({
    port: 0,
    fetch: () => new Response("", { status: 404 }),
  });
  servers.push(plain);
  const h = harness();
  expect(await h.logins.token(`ws://localhost:${plain.port}/ws`)).toBe("");
});

test("without a saved sign-in, a token needs sign-in", async () => {
  const idp = fakeIdp({});
  const h = harness();
  await expect(h.logins.token(idp.ws)).rejects.toBeInstanceOf(SignInRequired);
});

test("sign-in sends PKCE and state, then saves the refresh token", async () => {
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
  expect(h.saved.get(idp.key)).toBe("r1");
  expect(await h.logins.token(idp.ws)).toBe(
    jwt({ preferred_username: "maya" }),
  );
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

test("a saved refresh token is used and the rotated one saved", async () => {
  const idp = fakeIdp({
    refreshReplies: [
      { access_token: "a1", refresh_token: "r2", expires_in: 300 },
    ],
  });
  const h = harness();
  h.saved.set(idp.key, "r1");
  expect(await h.logins.token(idp.ws)).toBe("a1");
  expect(h.saved.get(idp.key)).toBe("r2");
  expect(h.logs).toEqual([
    `using saved sign-in for ${idp.issuer} as unknown user`,
  ]);
});

test("concurrent first reads use the saved refresh token once", async () => {
  const idp = fakeIdp({
    refreshReplies: [
      { access_token: "a1", refresh_token: "r2", expires_in: 300 },
    ],
  });
  const h = harness();
  h.saved.set(idp.key, "r1");
  const [x, y] = await Promise.all([
    h.logins.token(idp.ws),
    h.logins.token(idp.ws),
  ]);
  expect([x, y]).toEqual(["a1", "a1"]);
  expect(idp.requests).toHaveLength(1);
});

test("a rejected saved refresh token is dropped and needs sign-in", async () => {
  const idp = fakeIdp({ refreshReplies: [{ error: "invalid_grant" }] });
  const h = harness();
  h.saved.set(idp.key, "stale");
  await expect(h.logins.token(idp.ws)).rejects.toBeInstanceOf(SignInRequired);
  expect(h.saved.has(idp.key)).toBe(false);
});

test("refreshes near expiry and keeps the rotated refresh token", async () => {
  const idp = fakeIdp({
    codeReplies: [{ access_token: "a1", refresh_token: "r1", expires_in: 300 }],
    refreshReplies: [
      { access_token: "a2", refresh_token: "r2", expires_in: 300 },
      { access_token: "a3", expires_in: 300 },
    ],
  });
  const h = harness();
  await signIn(h, idp);
  h.advance(250_000);
  const [x, y] = await Promise.all([
    h.logins.token(idp.ws),
    h.logins.token(idp.ws),
  ]);
  expect([x, y]).toEqual(["a2", "a2"]);
  h.advance(250_000);
  expect(await h.logins.token(idp.ws)).toBe("a3");
  const refreshes = idp.requests.filter(
    (r) => r.grant_type === "refresh_token",
  );
  expect(refreshes.map((r) => r.refresh_token)).toEqual(["r1", "r2"]);
  expect(h.saved.get(idp.key)).toBe("r2");
});

test("a rejected refresh while running needs sign-in again", async () => {
  const idp = fakeIdp({
    codeReplies: [{ access_token: "a1", refresh_token: "r1", expires_in: 300 }],
    refreshReplies: [{ error: "invalid_grant", error_description: "revoked" }],
  });
  const h = harness();
  await signIn(h, idp);
  h.advance(250_000);
  await expect(h.logins.token(idp.ws)).rejects.toBeInstanceOf(SignInRequired);
  expect(h.logs).toContain(
    `sign-in for ${idp.issuer} expired: http://localhost:${new URL(idp.issuer).port}/token: invalid_grant (revoked)`,
  );
});

test("servers on one issuer share a single sign-in", async () => {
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
  expect(await h.logins.token(`ws://localhost:${other.port}/ws`)).toBe("a1");
});

test("an issuer without an authorization endpoint fails", async () => {
  const idp = fakeIdp({ authorizationEndpoint: false });
  const h = harness();
  await expect(h.logins.start(idp.ws, REDIRECT)).rejects.toThrow(
    "missing authorization_endpoint",
  );
});
