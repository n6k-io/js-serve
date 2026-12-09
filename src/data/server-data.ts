import type { Connect, MetadataFns } from "@n6k.io/ui/duckdb";
import type { DataSources } from "../render/vite-plugin";

export type Engine = { connect: Connect; metadataFns: MetadataFns };

// `failures`: per-alias reasons a source has no server data. `skipped`: why the page has none at all.
// `signIn`: per alias whose server needs a sign-in, the issuer to sign in with.
// `engine` undefined without `skipped` means the page has no data sources.
export type Lookup = {
  engine: Engine | undefined;
  failures: Record<string, string>;
  signIn?: Record<string, string>;
  skipped?: string;
};

export type ServerData = {
  engineFor: (page: string, sources: DataSources) => Promise<Lookup>;
  stop: () => void;
};

export const NO_DATA: ServerData = {
  engineFor: async () => ({ engine: undefined, failures: {} }),
  stop: () => {},
};

export const DATA_TIMEOUT_MS = 10_000;
