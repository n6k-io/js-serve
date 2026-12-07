export const SIGN_IN_REQUIRED = "sign-in required";
export const LOGIN_PREFIX = "/_n6k/login/";
export const SIGN_IN_PREFIX = "/_n6k/sign-in/";
export const STATUS_PREFIX = "/_n6k/status/";
export const CALLBACK_PATH = "/_n6k/callback";
export const LOGOUT_PATH = "/_n6k/logout";

// Per alias, why the server has no data for it; `signedIn` when any source reads through a sign-in.
export type PageStatus = {
  failures: Record<string, string>;
  signedIn: boolean;
};

// One entry per issuer still to sign in to; `alias` is any source it covers.
export type SignIn = { issuer: string; alias: string };

export function loginPath(alias: string, page: string): string {
  return `${LOGIN_PREFIX}${encodeURIComponent(alias)}?page=${encodeURIComponent(page)}`;
}

export function issuerName(issuer: string): string {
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
