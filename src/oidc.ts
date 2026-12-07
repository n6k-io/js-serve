import {
  OidcError,
  authorizeUrl,
  codeGrant,
  discover,
  pkce,
  refreshGrant,
  who,
  type Endpoints,
  type OidcOptions,
  type Tokens,
} from "./oidc-grants";

import { SavedLogins, loginKey, serverOf } from "./saved-logins";
import { SIGN_IN_REQUIRED } from "./sign-in";

export { OidcError, protectedResourceUrl } from "./oidc-grants";

const REFRESH_MARGIN_MS = 60_000;
const PENDING_MS = 10 * 60_000;

export class SignInRequired extends OidcError {
  constructor(readonly issuer: string) {
    super(SIGN_IN_REQUIRED);
  }
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

function loopback(url: string): string {
  const parsed = new URL(url);
  if (!/^https?:$/.test(parsed.protocol) || !LOOPBACK.has(parsed.hostname))
    throw new OidcError(`returnTo ${url}: not a loopback URL`);
  return parsed.href;
}

export class OidcSession {
  private refreshing: Promise<string> | undefined;

  constructor(
    private readonly endpoints: Endpoints,
    private tokens: Tokens,
    private readonly now: () => number,
    private readonly log: (line: string) => void,
    private readonly save: (refresh: string) => Promise<void>,
    private readonly expired: () => void,
  ) {}

  token(): Promise<string> {
    if (this.tokens.expiresAt - this.now() > REFRESH_MARGIN_MS)
      return Promise.resolve(this.tokens.access);
    this.refreshing ??= this.refresh().finally(() => {
      this.refreshing = undefined;
    });
    return this.refreshing;
  }

  private async refresh(): Promise<string> {
    const { issuer } = this.endpoints;
    const refresh = this.tokens.refresh;
    if (refresh) {
      try {
        this.tokens = await refreshGrant(this.endpoints, refresh, this.now());
        if (this.tokens.refresh !== refresh)
          await this.save(this.tokens.refresh!);
        return this.tokens.access;
      } catch (err) {
        if (!(err instanceof OidcError)) throw err;
        this.log(`sign-in for ${issuer} expired: ${err.message}`);
      }
    } else {
      this.log(`sign-in for ${issuer} expired and cannot be refreshed`);
    }
    this.expired();
    throw new SignInRequired(issuer);
  }
}

type Pending = {
  endpoints: Endpoints;
  key: string;
  server: string;
  verifier: string;
  redirectUri: string;
  returnTo?: string;
  expiresAt: number;
};

// A failed or missing sign-in is not cached: the next call reads the saved
// logins again, so a login completed by another process is picked up.
export class OidcLogins {
  private readonly sessions = new Map<string, Promise<OidcSession>>();
  // Logins whose refresh token is saved: a `logout` from any process removes it,
  // and a session here ends with it.
  private readonly backed = new Set<string>();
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
    const server = serverOf(wsUrl);
    let found = this.discovered.get(server);
    if (!found) {
      found = discover(wsUrl);
      this.discovered.set(server, found);
      found.catch(() => this.discovered.delete(server));
    }
    return found;
  }

  // "" when the server does not offer sign-in.
  async token(wsUrl: string): Promise<string> {
    const session = await this.sessionFor(wsUrl);
    return session ? session.token() : "";
  }

  async sessionFor(wsUrl: string): Promise<OidcSession | undefined> {
    const endpoints = await this.endpoints(wsUrl);
    if (!endpoints) return undefined;
    const key = loginKey(endpoints.issuer, endpoints.clientId);
    let session = this.sessions.get(key);
    if (
      session &&
      this.backed.has(key) &&
      !(await this.saved.refreshToken(key))
    ) {
      this.sessions.delete(key);
      this.backed.delete(key);
      throw new SignInRequired(endpoints.issuer);
    }
    if (!session) {
      const loading = this.load(endpoints, key, wsUrl);
      this.sessions.set(key, loading);
      loading.catch(() => {
        if (this.sessions.get(key) === loading) this.sessions.delete(key);
      });
      session = loading;
    }
    return session;
  }

  private async load(
    endpoints: Endpoints,
    key: string,
    wsUrl: string,
  ): Promise<OidcSession> {
    const { log, now } = this.options;
    const stored = await this.saved.refreshToken(key);
    if (!stored) throw new SignInRequired(endpoints.issuer);
    let tokens: Tokens;
    try {
      tokens = await refreshGrant(endpoints, stored, now());
    } catch (err) {
      if (!(err instanceof OidcError)) throw err;
      log(`saved sign-in for ${endpoints.issuer} rejected: ${err.message}`);
      await this.saved.remove(key);
      throw new SignInRequired(endpoints.issuer);
    }
    log(`using saved sign-in for ${endpoints.issuer} as ${who(tokens.access)}`);
    if (tokens.refresh && tokens.refresh !== stored)
      await this.saved.setRefreshToken(key, tokens.refresh);
    await this.saved.addServer(key, serverOf(wsUrl));
    this.backed.add(key);
    return this.session(endpoints, key, tokens);
  }

  async start(
    wsUrl: string,
    redirectUri: string,
    returnTo?: string,
  ): Promise<string> {
    const back = returnTo === undefined ? undefined : loopback(returnTo);
    const endpoints = await this.endpoints(wsUrl);
    if (!endpoints)
      throw new OidcError(`${serverOf(wsUrl)} does not offer sign-in`);
    const now = this.options.now();
    for (const [state, p] of this.pending)
      if (p.expiresAt <= now) this.pending.delete(state);
    const { verifier, challenge } = await pkce();
    const state = Buffer.from(
      crypto.getRandomValues(new Uint8Array(16)),
    ).toString("base64url");
    this.pending.set(state, {
      endpoints,
      key: loginKey(endpoints.issuer, endpoints.clientId),
      server: serverOf(wsUrl),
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
    const tokens = await codeGrant(
      p.endpoints,
      { code, verifier: p.verifier, redirectUri: p.redirectUri },
      this.options.now(),
    );
    if (tokens.refresh) {
      await this.saved.setRefreshToken(p.key, tokens.refresh);
      this.backed.add(p.key);
    } else {
      this.backed.delete(p.key);
    }
    await this.saved.addServer(p.key, p.server);
    const user = who(tokens.access);
    this.options.log(`signed in to ${p.endpoints.issuer} as ${user}`);
    const session = this.session(p.endpoints, p.key, tokens);
    this.sessions.set(p.key, Promise.resolve(session));
    return { user, returnTo: p.returnTo };
  }

  async logout(): Promise<void> {
    await this.saved.removeAll();
    this.sessions.clear();
    this.backed.clear();
  }

  private session(endpoints: Endpoints, key: string, tokens: Tokens) {
    const { log, now } = this.options;
    const session: OidcSession = new OidcSession(
      endpoints,
      tokens,
      now,
      log,
      async (refresh) => {
        if (await this.saved.refreshToken(key))
          await this.saved.setRefreshToken(key, refresh);
      },
      () => {
        void this.sessions.get(key)?.then((current) => {
          if (current === session) this.sessions.delete(key);
        });
      },
    );
    return session;
  }
}
