export const LOGIN_PREFIX = "/_n6k/login/";
export const AUTH_PREFIX = "/_n6k/auth/";
export const SIGN_IN_PREFIX = "/_n6k/sign-in/";
export const STATUS_PREFIX = "/_n6k/status/";
export const CALLBACK_PATH = "/_n6k/callback";
export const LOGOUT_PATH = "/_n6k/logout";

// Per alias, why the server has no data for it; `signedIn` when any source reads through a sign-in.
export type PageStatus = {
  failures: Record<string, string>;
  signedIn: boolean;
};

// One entry per server still to sign in to; `alias` is any source it covers.
export type SignIn = { issuer: string; alias: string };

export function loginPath(alias: string, page: string): string {
  return `${LOGIN_PREFIX}${encodeURIComponent(alias)}?page=${encodeURIComponent(page)}`;
}

function issuerName(issuer: string): string {
  const url = new URL(issuer);
  return url.pathname.split("/").findLast(Boolean) ?? url.host;
}

export const SIGN_IN_CSS = `
.n6k-sign-in { min-height: 100vh; display: grid; place-items: center; font: 15px/1.5 system-ui, sans-serif; color: #111; background: #fafafa; }
.n6k-sign-in main { width: min(24rem, 90vw); padding: 2rem; border: 1px solid #e5e5e5; border-radius: 12px; background: #fff; }
.n6k-sign-in h1 { margin: 0 0 .25rem; font-size: 1.25rem; }
.n6k-sign-in p { margin: 0 0 1.5rem; color: #555; }
.n6k-sign-in a { display: block; margin-top: .5rem; padding: .6rem 1rem; border-radius: 8px; background: #111; color: #fff; text-align: center; text-decoration: none; }
.n6k-sign-in small { display: block; margin-top: .25rem; color: #888; text-align: center; word-break: break-all; }
.n6k-sign-in code { font-size: .9em; word-break: break-all; }
.n6k-sign-in form { display: flex; gap: .5rem; }
.n6k-sign-in input { flex: 1; min-width: 0; padding: .55rem .75rem; border: 1px solid #ccc; border-radius: 8px; font: inherit; }
.n6k-sign-in button { padding: .6rem 1rem; border: 0; border-radius: 8px; background: #111; color: #fff; font: inherit; cursor: pointer; }
`;

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(text: string): string {
  return text.replaceAll(/["&'<>]/g, (c) => ESCAPES[c]!);
}

export function signInMarkup(
  signIns: SignIn[],
  href: (alias: string) => string,
): string {
  const buttons = signIns.map(
    ({ issuer, alias }) =>
      `<a href="${escapeHtml(href(alias))}" data-alias="${escapeHtml(alias)}">Sign in to ${escapeHtml(issuerName(issuer))}</a><small>${escapeHtml(issuer)}</small>`,
  );
  return `<div class="n6k-sign-in"><main><h1>Sign in</h1><p>This page reads data that needs you to sign in.</p>${buttons.join("")}</main></div>`;
}
