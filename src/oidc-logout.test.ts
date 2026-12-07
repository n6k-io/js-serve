import { afterEach, expect, test } from "bun:test";
import { SignInRequired } from "./oidc";
import { fakeIdp, harness, servers, signIn } from "./oidc-kit";

afterEach(() => {
  for (const s of servers.splice(0)) s.stop(true);
});

test("a logout from another process ends a running session", async () => {
  const idp = fakeIdp({
    codeReplies: [{ access_token: "a1", refresh_token: "r1", expires_in: 300 }],
  });
  const h = harness();
  await signIn(h, idp);
  expect(await h.logins.token(idp.ws)).toBe("a1");
  h.saved.clear();
  await expect(h.logins.token(idp.ws)).rejects.toBeInstanceOf(SignInRequired);
});

test("a refresh after logout does not save the rotated token", async () => {
  const idp = fakeIdp({
    codeReplies: [{ access_token: "a1", refresh_token: "r1", expires_in: 300 }],
    refreshReplies: [
      { access_token: "a2", refresh_token: "r2", expires_in: 300 },
    ],
  });
  const h = harness();
  await signIn(h, idp);
  const session = await h.logins.sessionFor(idp.ws);
  h.saved.clear();
  h.advance(250_000);
  expect(await session!.token()).toBe("a2");
  expect(h.saved.has(idp.key)).toBe(false);
});

test("logout drops saved and running sign-ins", async () => {
  const idp = fakeIdp({
    codeReplies: [{ access_token: "a1", refresh_token: "r1", expires_in: 300 }],
  });
  const h = harness();
  await signIn(h, idp);
  await h.logins.logout();
  expect(h.saved.has(idp.key)).toBe(false);
  await expect(h.logins.token(idp.ws)).rejects.toBeInstanceOf(SignInRequired);
});
