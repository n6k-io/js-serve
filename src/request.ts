import { createContext } from "react";

// The request's query string during a server render; null otherwise.
export const SearchContext = createContext<string | null>(null);

// Abort reason for data boundaries the server leaves to the client; the client's onRecoverableError (page-client.tsx) ignores it.
export const CLIENT_DATA = "n6k: data renders in the browser";

// Element holding the server's dehydrated query cache.
export const STATE_ID = "n6k-state";

// Element holding the page as data (PageJson), so the client renders without fetching it.
export const PAGE_ID = "n6k-page";

// The page as data; gated like every route that carries the user's data.
export const PAGE_PREFIX = "/_n6k/page/";

// Sent over Vite's HMR channel with a page key when that page's file changes.
export const RELOAD_EVENT = "n6k:reload";

// Marks the shell's inlined CSS, removed once the entry's own CSS import has applied.
export const SSR_STYLE_ATTR = "data-n6k-ssr";

// Element holding the server render's summary, shown in Status.
export const SUMMARY_ID = "n6k-ssr";

export type ServerRender = {
  ms: number;
  reads: number;
  failedReads: number;
  failures: Record<string, string>;
  skipped?: string;
  error?: string;
};

// A page token (see auth.ts) in a request header, or the start URL's query.
export const TOKEN_HEADER = "x-n6k-token";
export const TOKEN_PARAM = "token";
