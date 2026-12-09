import {
  OidcError,
  authorizeUrl,
  codeGrant,
  discover,
  pkce,
  who,
  type Endpoints,
  type OidcOptions,
} from "./oidc-grants";
import { SavedLogins, scopeOf } from "./saved-logins";

const PENDING_MS = 10 * 60_000;

export type LoginStatus = { issuer: string; signedIn: boolean };

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

function loopback(url: string): string {
  const parsed = new URL(url);
  if (!/^https?:$/.test(parsed.protocol) || !LOOPBACK.has(parsed.hostname))
    throw new OidcError(`returnTo ${url}: not a loopback URL`);
  return parsed.href;
}

type Pending = {
  endpoints: Endpoints;
  scope: string;
  verifier: string;
  redirectUri: string;
  returnTo?: string;
  expiresAt: number;
};

// Signs in with PKCE and stores the refresh token as the persistent n6k_refresh
// secret `n6kd auth login` would; LoginTokens mints access tokens from it.
export class OidcLogins {
  private readonly discovered = new Map<
    string,
    Promise<Endpoints | undefined>
  >();
  private readonly pending = new Map<string, Pending>();
  private readonly options: Required<OidcOptions>;

  constructor(
    private readonly saved: SavedLogins = new SavedLogins(),
    options: OidcOptions = {},
  ) {
    this.options = {
      log: options.log ?? ((line) => console.error(line)),
      now: options.now ?? Date.now,
    };
  }

  private endpoints(wsUrl: string): Promise<Endpoints | undefined> {
    const scope = scopeOf(wsUrl);
    let found = this.discovered.get(scope);
    if (!found) {
      found = discover(wsUrl);
      this.discovered.set(scope, found);
      found.catch(() => this.discovered.delete(scope));
    }
    return found;
  }

  // Undefined when the server does not offer sign-in.
  async status(wsUrl: string): Promise<LoginStatus | undefined> {
    const endpoints = await this.endpoints(wsUrl);
    if (!endpoints) return undefined;
    return {
      issuer: endpoints.issuer,
      signedIn: await this.saved.has(scopeOf(wsUrl)),
    };
  }

  async start(
    wsUrl: string,
    redirectUri: string,
    returnTo?: string,
  ): Promise<string> {
    const back = returnTo === undefined ? undefined : loopback(returnTo);
    const endpoints = await this.endpoints(wsUrl);
    if (!endpoints)
      throw new OidcError(`${scopeOf(wsUrl)} does not offer sign-in`);
    const now = this.options.now();
    for (const [state, p] of this.pending)
      if (p.expiresAt <= now) this.pending.delete(state);
    const { verifier, challenge } = await pkce();
    const state = Buffer.from(
      crypto.getRandomValues(new Uint8Array(16)),
    ).toString("base64url");
    this.pending.set(state, {
      endpoints,
      scope: scopeOf(wsUrl),
      verifier,
      redirectUri,
      returnTo: back,
      expiresAt: now + PENDING_MS,
    });
    return authorizeUrl(endpoints, { redirectUri, state, challenge });
  }

  async complete(
    state: string,
    code: string,
  ): Promise<{ user: string; returnTo?: string }> {
    const p = this.pending.get(state);
    this.pending.delete(state);
    if (!p || p.expiresAt <= this.options.now())
      throw new OidcError("unknown or expired sign-in; start it again");
    const { endpoints } = p;
    const tokens = await codeGrant(
      endpoints,
      { code, verifier: p.verifier, redirectUri: p.redirectUri },
      this.options.now(),
    );
    if (!tokens.refresh)
      throw new OidcError(
        `${endpoints.issuer} returned no refresh token; the client needs offline_access`,
      );
    const name = await this.saved.save({
      scope: p.scope,
      refreshToken: tokens.refresh,
      tokenEndpoint: endpoints.tokenEndpoint,
      clientId: endpoints.clientId,
    });
    const user = who(tokens.access);
    this.options.log(
      `signed in to ${endpoints.issuer} as ${user}; stored ${name} for ${p.scope}`,
    );
    return { user, returnTo: p.returnTo };
  }

  // The issuer's redirect back to /_n6k/callback.
  callback(
    params: URLSearchParams,
  ): Promise<{ user: string; returnTo?: string }> {
    const error = params.get("error");
    if (error)
      throw new OidcError(
        [error, params.get("error_description")].filter(Boolean).join(": "),
      );
    return this.complete(params.get("state") ?? "", params.get("code") ?? "");
  }

  async logout(): Promise<void> {
    await this.saved.removeAll();
  }
}
