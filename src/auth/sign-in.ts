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
