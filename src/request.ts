import { createContext } from "react";

// The request's query string during a server render; null otherwise.
export const SearchContext = createContext<string | null>(null);

// Abort reason for data boundaries the server leaves to the client; the client's onRecoverableError (page-client.tsx) ignores it.
export const CLIENT_DATA = "n6k: data renders in the browser";

// Element holding the server's dehydrated query cache.
export const STATE_ID = "n6k-state";

// Element holding the page as data (PageJson), so the client renders without fetching it.
export const PAGE_ID = "n6k-page";

// <meta name> in a page shell holding the page's key, for its client entry.
export const PAGE_KEY_META = "n6k-page-key";

// The page as data; gated like every route that carries the user's data.
export const PAGE_PREFIX = "/_n6k/page/";

// A page's compute-path WebSocket, COMPUTE_PREFIX<page>/ws; gated like PAGE_PREFIX, or by its HELLO token.
export const COMPUTE_PREFIX = "/_n6k/compute/";

// ACCESS_TOKEN_PREFIX<page>/<alias>: an access token for the alias's server; gated like PAGE_PREFIX.
export const ACCESS_TOKEN_PREFIX = "/_n6k/access-token/";

// A page's reload stream (text/event-stream); gated like PAGE_PREFIX.
export const EVENTS_PREFIX = "/_n6k/events/";

// Sent on EVENTS_PREFIX when the page's file, or a file its CSS scans, changes.
export const RELOAD_EVENT = "n6k:reload";

// A page's Tailwind CSS; gated like PAGE_PREFIX.
export const CSS_PREFIX = "/_n6k/css/";
// The panel HTML names the root CSS here; the loader links it, so it never blocks the loader.
export const ROOT_CSS_META = "n6k-root-css";

// A module exporting start(key) for the page's client: the MCP panel imports it. Ungated: it carries no page content.
export const START_PREFIX = "/_n6k/start/";

// The page's CSS element: inlined by the server render, else filled by the client from CSS_PREFIX.
export const SSR_STYLE_ATTR = "data-n6k-ssr";
export const SSR_STYLE = `style[${SSR_STYLE_ATTR}]`;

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

// A page token (see Auth) in a request header, or the start URL's query.
export const TOKEN_HEADER = "x-n6k-token";
export const TOKEN_PARAM = "token";

export const PANEL_LOG_PATH = "/_n6k/panel-log";
