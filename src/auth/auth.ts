import path from "node:path";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { configDir } from "../paths";
import { TOKEN_HEADER, TOKEN_PARAM } from "../request";

export const REFUSED = "refused: no valid n6k-serve token";
// Accepts a page token for any page.
export const ANY_PAGE = Symbol("any page");

const SESSION_MS = 7 * 24 * 3_600_000;
const PAGE_MS = 24 * 3_600_000;

export const tokenFile = (env = process.env) =>
  path.join(configDir(env), "token");

function same(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function cookies(req: IncomingMessage): Map<string, string> {
  const found = new Map<string, string>();
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0) found.set(part.slice(0, at).trim(), part.slice(at + 1).trim());
  }
  return found;
}

// The root secret only the user can read, and the tokens derived from it.
export class Auth {
  readonly root: string;

  constructor(
    secret: Buffer,
    private readonly now: () => number = Date.now,
  ) {
    this.root = secret.toString("base64url");
  }

  // Creates the secret on first use; refuses one that others can read.
  static load(file = tokenFile()): Auth {
    if (!existsSync(file)) {
      mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      writeFileSync(file, randomBytes(32).toString("base64url"), {
        flag: "wx",
        mode: 0o600,
      });
      chmodSync(file, 0o600);
    }
    const mode = statSync(file).mode & 0o777;
    // Windows chmod sets only the read-only bit; mode is not an access check there.
    if (process.platform !== "win32" && (mode & 0o077) !== 0)
      throw new Error(
        `${file} can be read by other users (mode ${mode.toString(8)}); chmod 600 it`,
      );
    return new Auth(
      Buffer.from(readFileSync(file, "utf8").trim(), "base64url"),
    );
  }

  private sign(scope: string, expires: number): string {
    return createHmac("sha256", this.root)
      .update(`${scope}|${expires}`)
      .digest("base64url");
  }

  // `<scope>.<expires>.<signature>`, the scope base64url-encoded.
  private mint(scope: string, ttl: number): string {
    const expires = this.now() + ttl;
    const named = Buffer.from(scope).toString("base64url");
    return `${named}.${expires}.${this.sign(scope, expires)}`;
  }

  // The token's scope when its signature holds and it has not expired.
  private scopeOf(token: string): string | undefined {
    const [named, exp, sig, extra] = token.split(".");
    if (named === undefined || sig === undefined || extra !== undefined)
      return undefined;
    const expires = Number(exp);
    if (!Number.isSafeInteger(expires) || expires <= this.now())
      return undefined;
    const scope = Buffer.from(named, "base64url").toString("utf8");
    return same(sig, this.sign(scope, expires)) ? scope : undefined;
  }

  sessionToken(): string {
    return this.mint("session", SESSION_MS);
  }

  pageToken(page: string): string {
    return this.mint(`page:${page}`, PAGE_MS);
  }

  cookieName(port: number): string {
    return `n6k_session_${port}`;
  }

  // One per page, so opening another page does not close this one.
  private pageCookiePrefix(port: number): string {
    return `n6k_page_${port}_`;
  }

  private pageCookieName(port: number, page: string): string {
    return (
      this.pageCookiePrefix(port) + Buffer.from(page).toString("base64url")
    );
  }

  private pageTokenFor(token: string, page: string | typeof ANY_PAGE) {
    const scope = this.scopeOf(token);
    if (!scope?.startsWith("page:")) return false;
    return page === ANY_PAGE || scope === `page:${page}`;
  }

  // The control API's check: only the root secret, as a bearer token.
  isRoot(req: IncomingMessage): boolean {
    const bearer = req.headers.authorization;
    return (
      bearer?.startsWith("Bearer ") === true && same(bearer.slice(7), this.root)
    );
  }

  // `page` is the page the route serves; a page token is valid only there,
  // or for any page with ANY_PAGE. Without `page`, page tokens are refused.
  allows(
    req: IncomingMessage,
    url: URL,
    port: number,
    page?: string | typeof ANY_PAGE,
  ): boolean {
    if (this.isRoot(req)) return true;
    const jar = cookies(req);
    const session = jar.get(this.cookieName(port));
    if (session !== undefined && this.scopeOf(session) === "session")
      return true;
    const pageCookies =
      page === undefined
        ? []
        : page === ANY_PAGE
          ? [...jar]
              .filter(([name]) => name.startsWith(this.pageCookiePrefix(port)))
              .map(([, value]) => value)
          : [jar.get(this.pageCookieName(port, page))];
    if (
      page !== undefined &&
      pageCookies.some(
        (token) => token !== undefined && this.pageTokenFor(token, page),
      )
    )
      return true;
    const header = req.headers[TOKEN_HEADER];
    const given = [
      typeof header === "string" ? header : undefined,
      url.searchParams.get(TOKEN_PARAM) ?? undefined,
    ];
    return given.some(
      (token) => token !== undefined && this.allowsToken(token, page),
    );
  }

  // The root secret, or with `page` a page token valid there.
  allowsToken(token: string, page?: string | typeof ANY_PAGE): boolean {
    return (
      same(token, this.root) ||
      (page !== undefined && this.pageTokenFor(token, page))
    );
  }

  // A navigation carrying `?token=`: trade it for a cookie and redirect to
  // the same URL without it. The root secret becomes a session for every page;
  // a page token, a cookie for its page alone. True when it answered.
  exchange(res: ServerResponse, url: URL, port: number): boolean {
    const token = url.searchParams.get(TOKEN_PARAM);
    if (token === null) return false;
    const scope = this.scopeOf(token);
    let cookie: string;
    if (same(token, this.root))
      cookie = `${this.cookieName(port)}=${this.sessionToken()}; Max-Age=${SESSION_MS / 1000}`;
    else if (scope?.startsWith("page:"))
      cookie = `${this.pageCookieName(port, scope.slice(5))}=${token}; Max-Age=${PAGE_MS / 1000}`;
    else return false;
    const clean = new URL(url);
    clean.searchParams.delete(TOKEN_PARAM);
    res.writeHead(303, {
      Location: clean.pathname + clean.search,
      "Set-Cookie": `${cookie}; HttpOnly; SameSite=Strict; Path=/`,
      "Cache-Control": "no-store",
    });
    res.end();
    return true;
  }
}

export { TOKEN_HEADER, TOKEN_PARAM } from "../request";
