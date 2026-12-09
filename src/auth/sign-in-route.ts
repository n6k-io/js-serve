import type { IncomingMessage, ServerResponse } from "node:http";
import type { LoginStatus } from "./oidc";
import { scopeOf } from "./saved-logins";
import { REFUSED, TOKEN_PARAM } from "./auth";
import {
  AUTH_PREFIX,
  LOGIN_PREFIX,
  SIGN_IN_CSS,
  SIGN_IN_PREFIX,
  STATUS_PREFIX,
  type PageStatus,
  escapeHtml,
  loginPath,
  signInMarkup,
  type SignIn,
} from "./sign-in";
import {
  send,
  type Refused,
  type ServeOptions,
  type Site,
} from "../http/server";
import type { ServerData } from "../data/server-data";
import type { DataSources } from "../render/vite-plugin";
import { messageOf } from "../errors";

const CHECK_TIMEOUT_MS = 10_000;
const HTML = { "Content-Type": "text/html; charset=utf-8" };

// Undefined when options.signIn is unset, or the check fails or times out; those two are logged to options.log.
async function checked(
  options: ServeOptions,
  ws: string,
): Promise<LoginStatus | undefined> {
  const pending = options.signIn?.(ws);
  if (!pending) return undefined;
  const timeout = new Promise<"timeout">((resolve) =>
    setTimeout(resolve, CHECK_TIMEOUT_MS, "timeout"),
  );
  try {
    const status = await Promise.race([pending, timeout]);
    if (status !== "timeout") return status;
    options.log?.warn({ ws }, "sign-in check timed out");
  } catch (err) {
    options.log?.warn({ err, ws }, "sign-in check failed");
  }
  // Its reads fail with the real error; the page is not held back for it.
  return undefined;
}

// One sign-in per server that needs one; a source that fails otherwise is left to fail on its own reads.
export async function signInsNeeded(
  data: ServerData,
  key: string,
  sources: DataSources,
): Promise<SignIn[]> {
  const { signIn = {} } = await data.engineFor(key, sources);
  const byServer = new Map<string, SignIn>();
  for (const [alias, issuer] of Object.entries(signIn)) {
    const ws = sources.data[alias];
    if (ws === undefined || sources.tokens[alias]) continue;
    const server = scopeOf(ws);
    if (!byServer.has(server)) byServer.set(server, { issuer, alias });
  }
  return [...byServer.values()];
}

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(title)}</title>
    <style>body { margin: 0; }${SIGN_IN_CSS}</style>
  </head>
  <body>${body}</body>
</html>`;
}

function message(title: string, detail: string): string {
  return page(
    title,
    `<div class="n6k-sign-in"><main><h1>${escapeHtml(title)}</h1><p>${escapeHtml(detail)}</p></main></div>`,
  );
}

// Submitting the form reloads url with ?token=, which Auth.exchange trades for a cookie.
export function tokenPage(url: URL): string {
  const kept = [...url.searchParams]
    .filter(([name]) => name !== TOKEN_PARAM)
    .map(
      ([name, value]) =>
        `<input type="hidden" name="${escapeHtml(name)}" value="${escapeHtml(value)}" />`,
    )
    .join("");
  const link = `${url.origin}/?${TOKEN_PARAM}=…`;
  return page(
    "Access link needed",
    `<div class="n6k-sign-in"><main><h1>Access link needed</h1><p>Open the link n6k-serve printed in the terminal where it was started (<code>${escapeHtml(link)}</code>), or paste the token from it here.</p><form method="get" action="${escapeHtml(url.pathname)}">${kept}<input name="${TOKEN_PARAM}" placeholder="token" autocomplete="off" required autofocus /><button type="submit">Open</button></form></main></div>`,
  );
}

export function loginPage(
  signIns: SignIn[],
  pageKey: string,
  returnTo: string,
): string {
  const back = `&returnTo=${encodeURIComponent(returnTo)}`;
  return page(
    "Sign in",
    signInMarkup(signIns, (alias) => loginPath(alias, pageKey) + back),
  );
}

export async function serveSignIns(
  site: Site,
  data: ServerData,
  res: ServerResponse,
  pathname: string,
  refused: Refused,
): Promise<void> {
  const key = decodeURIComponent(pathname.slice(SIGN_IN_PREFIX.length));
  if (refused(key)) return send(res, 403, REFUSED);
  const served = site.page(key);
  if (!served) return send(res, 404, `no page ${key}`);
  const signIns = await signInsNeeded(data, key, served.dataSources());
  send(res, 200, JSON.stringify(signIns), {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
}

export async function serveStatus(
  site: Site,
  options: ServeOptions,
  data: ServerData,
  res: ServerResponse,
  pathname: string,
  refused: Refused,
): Promise<void> {
  const key = decodeURIComponent(pathname.slice(STATUS_PREFIX.length));
  if (refused(key)) return send(res, 403, REFUSED);
  const served = site.page(key);
  if (!served) return send(res, 404, `no page ${key}`);
  const sources = served.dataSources();
  const { failures, skipped } = await data.engineFor(key, sources);
  const statuses = await Promise.all(
    Object.entries(sources.data)
      .filter(([alias]) => !sources.tokens[alias])
      .map(([, ws]) => checked(options, ws)),
  );
  const status: PageStatus = {
    failures: skipped
      ? Object.fromEntries(Object.keys(sources.data).map((a) => [a, skipped]))
      : failures,
    signedIn: statuses.some((s) => s?.signedIn === true),
  };
  send(res, 200, JSON.stringify(status), {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
}

export async function serveLogin(
  options: ServeOptions,
  res: ServerResponse,
  url: URL,
  refused: Refused,
): Promise<void> {
  const page = url.searchParams.get("page") ?? "";
  if (refused(page)) return send(res, 403, REFUSED);
  if (!options.login) return send(res, 404, "sign-in is not offered here");
  const alias = decodeURIComponent(url.pathname.slice(LOGIN_PREFIX.length));
  try {
    const to = await options.login(
      alias,
      page,
      url.searchParams.get("returnTo") ?? undefined,
    );
    res.writeHead(303, { Location: to, "Cache-Control": "no-store" });
    res.end();
  } catch (err) {
    send(res, 502, messageOf(err));
  }
}

export async function serveAuth(
  options: ServeOptions,
  res: ServerResponse,
  url: URL,
): Promise<void> {
  if (!options.loginHost) return send(res, 404, "sign-in is not offered here");
  const host = decodeURIComponent(url.pathname.slice(AUTH_PREFIX.length));
  try {
    const to = await options.loginHost(host);
    res.writeHead(303, { Location: to, "Cache-Control": "no-store" });
    res.end();
  } catch (err) {
    send(res, 502, messageOf(err));
  }
}

export async function serveLogout(
  options: ServeOptions,
  req: IncomingMessage,
  res: ServerResponse,
  refused: () => boolean,
): Promise<void> {
  if (refused()) return send(res, 403, REFUSED);
  if (!options.logout) return send(res, 404, "sign-in is not offered here");
  if (req.method !== "POST") return send(res, 405, "POST to sign out");
  try {
    await options.logout();
    send(res, 200, "signed out");
  } catch (err) {
    send(res, 502, messageOf(err));
  }
}

export async function serveCallback(
  options: ServeOptions,
  res: ServerResponse,
  url: URL,
): Promise<void> {
  if (!options.callback) return send(res, 404, "sign-in is not offered here");
  try {
    const { user, returnTo } = await options.callback(url.searchParams);
    if (returnTo) {
      res.writeHead(303, { Location: returnTo, "Cache-Control": "no-store" });
      res.end();
      return;
    }
    send(
      res,
      200,
      message(
        `Signed in as ${user}`,
        "Return to where you started; the page loads on its own.",
      ),
      HTML,
    );
  } catch (err) {
    send(res, 400, message("Sign-in failed", messageOf(err)), HTML);
  }
}
