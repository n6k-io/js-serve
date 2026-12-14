import { afterAll, expect, test } from "bun:test";
import { ApiKeyLogin, LoginTokens } from "./login-tokens";
import type { Login, SavedLogins } from "./saved-logins";

const issuer = Bun.serve({
  port: 0,
  fetch: () => Response.json({ access_token: "access-1", expires_in: 300 }),
});

afterAll(() => issuer.stop());

function tokensFor(logins: Record<string, Login>): LoginTokens {
  const saved = {
    login: async (scope: string) => logins[scope],
    save: async () => {},
  };
  return new LoginTokens(saved as unknown as SavedLogins);
}

test("expiringToken mints an access token from a refresh login", async () => {
  const tokens = tokensFor({
    "h:1": {
      kind: "refresh",
      name: "n6kd_login_h_1",
      scope: "h:1",
      refreshToken: "r",
      tokenEndpoint: issuer.url.href,
      clientId: "c",
    },
  });
  expect(await tokens.expiringToken("ws://h:1/ws")).toBe("access-1");
});

test("expiringToken refuses an API key, which never expires", async () => {
  const tokens = tokensFor({
    "h:1": { kind: "key", name: "n6kd_h_1", token: "key" },
  });
  expect(await tokens.token("ws://h:1/ws")).toBe("key");
  await expect(tokens.expiringToken("ws://h:1/ws")).rejects.toBeInstanceOf(
    ApiKeyLogin,
  );
});

test("expiringToken is undefined without a stored login", async () => {
  expect(await tokensFor({}).expiringToken("ws://h:1/ws")).toBeUndefined();
});
