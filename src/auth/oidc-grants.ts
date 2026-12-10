import { messageOf } from "../errors";

export class OidcError extends Error {}

const PROTECTED_RESOURCE_PATH = "/.well-known/oauth-protected-resource";
const LOGIN_SCOPES = ["openid", "email", "offline_access"];

export type OidcOptions = {
  log?: (line: string) => void;
  now?: () => number;
};

type Json = Record<string, unknown>;

export type Endpoints = {
  issuer: string;
  clientId: string;
  tokenEndpoint: string;
  authorizationEndpoint: string;
  scopes: string[];
};

function isJson(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(doc: Json, key: string, where: string): string {
  const value = doc[key];
  if (typeof value !== "string" || value === "")
    throw new OidcError(`${where}: missing ${key}`);
  return value;
}

function optionalStr(doc: Json, key: string): string | undefined {
  const value = doc[key];
  return typeof value === "string" && value !== "" ? value : undefined;
}

function num(doc: Json, key: string): number | undefined {
  const value = doc[key];
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

async function fetchJson(url: string): Promise<Json | undefined> {
  let res: Response;
  try {
    res = await fetch(url);
  } catch (err) {
    throw new OidcError(`${url}: ${messageOf(err)}`);
  }
  if (res.status === 404) return undefined;
  if (!res.ok) throw new OidcError(`${url}: HTTP ${res.status}`);
  const doc: unknown = await res.json().catch(() => {});
  if (!isJson(doc)) throw new OidcError(`${url}: not a JSON object`);
  return doc;
}

async function postForm(
  url: string,
  form: Record<string, string>,
): Promise<{ status: number; doc: Json }> {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: new URLSearchParams(form),
  });
  const doc: unknown = await res.json().catch(() => {});
  if (!isJson(doc)) throw new OidcError(`${url}: HTTP ${res.status}`);
  return { status: res.status, doc };
}

function oauthError(url: string, doc: Json): OidcError {
  const description = optionalStr(doc, "error_description");
  return new OidcError(
    `${url}: ${optionalStr(doc, "error") ?? "request failed"}${description ? ` (${description})` : ""}`,
  );
}

export function protectedResourceUrl(wsUrl: string): string {
  const url = new URL(wsUrl);
  const scheme = url.protocol === "wss:" ? "https:" : "http:";
  return `${scheme}//${url.host}${PROTECTED_RESOURCE_PATH}`;
}

// Uncached: false when the server is down or publishes no sign-in.
export async function offersSignIn(wsUrl: string): Promise<boolean> {
  try {
    return (await discover(wsUrl)) !== undefined;
  } catch {
    return false;
  }
}

// Undefined when the server publishes no protected-resource metadata.
export async function discover(wsUrl: string): Promise<Endpoints | undefined> {
  const metadataUrl = protectedResourceUrl(wsUrl);
  const resource = await fetchJson(metadataUrl);
  if (!resource) return undefined;
  const servers = resource.authorization_servers;
  if (
    !Array.isArray(servers) ||
    typeof servers[0] !== "string" ||
    servers[0] === ""
  )
    throw new OidcError(`${metadataUrl}: missing authorization_servers`);
  const issuer = servers[0];
  const clientId = str(resource, "client_id", metadataUrl);

  const configUrl = `${issuer.replace(/\/$/, "")}/.well-known/openid-configuration`;
  const config = await fetchJson(configUrl);
  if (!config) throw new OidcError(`${configUrl}: not found`);
  const supported = Array.isArray(config.scopes_supported)
    ? config.scopes_supported.filter((s) => typeof s === "string")
    : [];
  return {
    issuer,
    clientId,
    tokenEndpoint: str(config, "token_endpoint", configUrl),
    authorizationEndpoint: str(config, "authorization_endpoint", configUrl),
    scopes:
      supported.length === 0
        ? LOGIN_SCOPES
        : LOGIN_SCOPES.filter((s) => supported.includes(s)),
  };
}

export type Tokens = { access: string; refresh?: string; expiresAt: number };

function jwtClaims(token: string): Json {
  const payload = token.split(".", 2)[1];
  if (!payload) return {};
  try {
    const claims: unknown = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    );
    return isJson(claims) ? claims : {};
  } catch {
    return {};
  }
}

function jwtExpiry(token: string): number | undefined {
  const exp = num(jwtClaims(token), "exp");
  return exp === undefined ? undefined : exp * 1000;
}

export function who(token: string): string {
  const claims = jwtClaims(token);
  return (
    optionalStr(claims, "preferred_username") ??
    optionalStr(claims, "email") ??
    optionalStr(claims, "sub") ??
    "unknown user"
  );
}

function readTokens(doc: Json, url: string, now: number): Tokens {
  const access = str(doc, "access_token", url);
  const expiresIn = num(doc, "expires_in");
  return {
    access,
    refresh: optionalStr(doc, "refresh_token"),
    expiresAt:
      expiresIn === undefined
        ? (jwtExpiry(access) ?? Number.POSITIVE_INFINITY)
        : now + expiresIn * 1000,
  };
}

export type Pkce = { verifier: string; challenge: string };

export async function pkce(): Promise<Pkce> {
  const verifier = Buffer.from(
    crypto.getRandomValues(new Uint8Array(32)),
  ).toString("base64url");
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(verifier),
  );
  return {
    verifier,
    challenge: Buffer.from(digest).toString("base64url"),
  };
}

export function authorizeUrl(
  endpoints: Endpoints,
  params: { redirectUri: string; state: string; challenge: string },
): string {
  const url = new URL(endpoints.authorizationEndpoint);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: endpoints.clientId,
    redirect_uri: params.redirectUri,
    scope: endpoints.scopes.join(" "),
    state: params.state,
    code_challenge: params.challenge,
    code_challenge_method: "S256",
  }).toString();
  return url.href;
}

export async function codeGrant(
  endpoints: Endpoints,
  params: { code: string; verifier: string; redirectUri: string },
  now: number,
): Promise<Tokens> {
  const { tokenEndpoint, clientId } = endpoints;
  const { status, doc } = await postForm(tokenEndpoint, {
    grant_type: "authorization_code",
    code: params.code,
    code_verifier: params.verifier,
    redirect_uri: params.redirectUri,
    client_id: clientId,
  });
  if (status !== 200) throw oauthError(tokenEndpoint, doc);
  return readTokens(doc, tokenEndpoint, now);
}

export async function refreshGrant(
  endpoints: Pick<Endpoints, "tokenEndpoint" | "clientId">,
  refresh: string,
  now: number,
): Promise<Tokens> {
  const { tokenEndpoint, clientId } = endpoints;
  const { status, doc } = await postForm(tokenEndpoint, {
    grant_type: "refresh_token",
    refresh_token: refresh,
    client_id: clientId,
  });
  if (status !== 200) throw oauthError(tokenEndpoint, doc);
  const next = readTokens(doc, tokenEndpoint, now);
  return { ...next, refresh: next.refresh ?? refresh };
}
