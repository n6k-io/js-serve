import os from "node:os";
import path from "node:path";
import { mkdtempSync } from "node:fs";
import { OidcLogins } from "./oidc";
import { SavedLogins } from "./saved-logins";

type Form = Record<string, string>;

export function fakeIdp(script: {
  codeReplies?: object[];
  refreshReplies?: object[];
  authorizationEndpoint?: boolean;
}) {
  const codeReplies = [...(script.codeReplies ?? [])];
  const refreshReplies = [...(script.refreshReplies ?? [])];
  const requests: Form[] = [];
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const { pathname, origin: base } = new URL(req.url);
      if (pathname === "/.well-known/oauth-protected-resource")
        return Response.json({
          resource: "n6kd",
          authorization_servers: [`${base}/realm`],
          client_id: "n6k-cli",
        });
      if (pathname === "/realm/.well-known/openid-configuration")
        return Response.json({
          token_endpoint: `${base}/token`,
          ...(script.authorizationEndpoint !== false && {
            authorization_endpoint: `${base}/auth`,
          }),
          scopes_supported: ["openid", "offline_access"],
        });
      if (pathname === "/token") {
        const form = Object.fromEntries(new URLSearchParams(await req.text()));
        requests.push(form);
        const reply =
          form.grant_type === "refresh_token"
            ? refreshReplies.shift()
            : codeReplies.shift();
        if (!reply)
          return Response.json({ error: "exhausted" }, { status: 400 });
        return Response.json(reply, { status: "error" in reply ? 400 : 200 });
      }
      return new Response("not found", { status: 404 });
    },
  });
  servers.push(server);
  return {
    ws: `ws://localhost:${server.port}/ws`,
    issuer: `http://localhost:${server.port}/realm`,
    scope: `localhost:${server.port}`,
    requests,
  };
}

export const servers: { stop: (force?: boolean) => unknown }[] = [];
export const dirs: string[] = [];

export function harness() {
  let now = 1_000_000;
  const logs: string[] = [];
  const dir = mkdtempSync(path.join(os.tmpdir(), "n6k-secrets-"));
  dirs.push(dir);
  const saved = new SavedLogins(dir);
  const logins = new OidcLogins(saved, {
    log: (line) => logs.push(line),
    now: () => now,
  });
  return { logins, saved, logs, advance: (ms: number) => (now += ms) };
}

export const REDIRECT = "http://127.0.0.1:54761/_n6k/callback";

export async function signIn(
  h: ReturnType<typeof harness>,
  idp: ReturnType<typeof fakeIdp>,
) {
  const url = new URL(await h.logins.start(idp.ws, REDIRECT));
  const state = url.searchParams.get("state")!;
  return { url, state, user: await h.logins.complete(state, "the-code") };
}

export function jwt(claims: object): string {
  return `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.y`;
}
