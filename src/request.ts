import { createContext } from "react";

// The request's query string during a server render; null in the browser, where `location` is read instead.
export const SearchContext = createContext<string | null>(null);

// Abort reason for data boundaries the server leaves to the client; hydration ignores it.
export const CLIENT_DATA = "n6k: data renders in the browser";

// Element holding the server's dehydrated query cache.
export const STATE_ID = "n6k-state";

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
