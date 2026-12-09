import type { DataError } from "./data-duckdb";

// A server that failed stays failed until the stored logins change (needs-sign-in) or retryAt passes (unreachable).
export type ServerState =
  | { kind: "connected" }
  | {
      kind: "needs-sign-in";
      issuer: string | undefined;
      error: DataError;
      stamp: string | undefined;
    }
  | { kind: "unreachable"; error: DataError; retryAt: number; wait: number };

export type Failed = Exclude<ServerState, { kind: "connected" }>;

export const RETRY_MIN_MS = 1000;
export const RETRY_MAX_MS = 60_000;
