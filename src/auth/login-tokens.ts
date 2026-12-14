import { OidcError, refreshGrant } from "./oidc-grants";
import type { Logger } from "../log";
import { SavedLogins, scopeOf } from "./saved-logins";

const MARGIN_MS = 60_000;

// A refresh of a stored login failed with an OidcError: refused, or an unusable reply.
export class LoginRejected extends Error {}

// A browser may hold an access token, never an API key.
export class ApiKeyLogin extends Error {}

type Cached = { token: string; expiresAt: number; key?: true };

// Access tokens from the logins `n6kd auth login` and sign-in store. Locked-down
// DuckDBs get these as in-memory secrets and never read or write the store;
// this is the one place that refreshes, and it saves each rotated refresh token.
export class LoginTokens {
  private readonly cache = new Map<string, Cached>();
  private readonly minting = new Map<string, Promise<string | undefined>>();

  constructor(
    private readonly saved: SavedLogins = new SavedLogins(),
    private readonly log?: Logger,
    private readonly now: () => number = Date.now,
  ) {}

  // Undefined when no login is stored for the server.
  token(wsUrl: string): Promise<string | undefined> {
    const scope = scopeOf(wsUrl);
    const cached = this.cache.get(scope);
    if (cached && cached.expiresAt - this.now() > MARGIN_MS)
      return Promise.resolve(cached.token);
    let pending = this.minting.get(scope);
    if (!pending) {
      pending = this.mint(scope).finally(() => this.minting.delete(scope));
      this.minting.set(scope, pending);
    }
    return pending;
  }

  // As token(), refusing an API key login with ApiKeyLogin.
  async expiringToken(wsUrl: string): Promise<string | undefined> {
    const token = await this.token(wsUrl);
    if (this.cache.get(scopeOf(wsUrl))?.key)
      throw new ApiKeyLogin(
        `the login for ${scopeOf(wsUrl)} is an API key, which is not given to a browser`,
      );
    return token;
  }

  // The next token() reads the store again.
  forget(wsUrl: string): void {
    this.cache.delete(scopeOf(wsUrl));
  }

  private async mint(scope: string): Promise<string | undefined> {
    const login = await this.saved.login(scope);
    if (!login) {
      this.cache.delete(scope);
      return undefined;
    }
    if (login.kind === "key") {
      this.cache.set(scope, {
        token: login.token,
        expiresAt: Number.POSITIVE_INFINITY,
        key: true,
      });
      return login.token;
    }
    let tokens;
    try {
      tokens = await refreshGrant(login, login.refreshToken, this.now());
    } catch (err) {
      this.log?.warn({ err, login: login.name }, "token refresh refused");
      if (err instanceof OidcError)
        throw new LoginRejected(
          `the stored login ${login.name} was refused: ${err.message}`,
        );
      throw err;
    }
    if (tokens.refresh && tokens.refresh !== login.refreshToken) {
      await this.saved.save({ ...login, refreshToken: tokens.refresh });
      this.log?.info({ login: login.name }, "saved the rotated refresh token");
    }
    this.log?.info({ login: login.name }, "refreshed the access token");
    this.cache.set(scope, {
      token: tokens.access,
      expiresAt: tokens.expiresAt,
    });
    return tokens.access;
  }
}
