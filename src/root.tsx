import {
  createContext,
  useContext,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { duckdbBundle } from "virtual:n6k-duckdb-bundle";
import {
  N6kDuckDB,
  type DatabaseSpec,
  type SocketSpec,
  type WsStatus,
} from "@n6k.io/db";
import {
  DuckDBProvider,
  QueryProvider,
  type Connect,
  type MetadataFns,
} from "@n6k.io/ui/duckdb";
import { DuckDBConnectionGuard } from "@n6k.io/runtime";
import type { QueryClient } from "@tanstack/react-query";
import { SearchContext } from "./request";

export type DataState = WsStatus | "connecting" | "sign-in";

const DataStatusContext = createContext<Record<string, DataState>>({});

export function useDataStatus(): Record<string, DataState> {
  return useContext(DataStatusContext);
}

type SignIn = (alias: string, waiting: boolean) => void;

async function fetchToken(alias: string, signIn: SignIn): Promise<string> {
  const waiting = setTimeout(() => {
    console.warn(`${alias}: waiting for sign-in, see the n6k-serve terminal`);
    signIn(alias, true);
  }, 2000);
  try {
    const res = await fetch(`/_n6k/token/${alias}`, { cache: "no-store" });
    const body = await res.text();
    if (!res.ok) {
      console.error(`${alias}: no token: ${body}`);
      throw new Error(`token for ${alias}: ${body}`);
    }
    return body;
  } finally {
    clearTimeout(waiting);
    signIn(alias, false);
  }
}

function engine(
  data: Record<string, string>,
  tokens: Record<string, string>,
  catalogs: Record<string, string>,
  oidc: string[],
  signIn: SignIn,
): N6kDuckDB {
  const sockets: Record<string, SocketSpec> = {};
  const databases: Record<string, DatabaseSpec> = {};
  for (const [alias, url] of Object.entries(data)) {
    sockets[alias] = {
      connect: () => new WebSocket(url),
      token: oidc.includes(alias)
        ? () => fetchToken(alias, signIn)
        : Object.hasOwn(tokens, alias)
          ? tokens[alias]!
          : "",
    };
    databases[alias] = {
      socket: alias,
      catalog: Object.hasOwn(catalogs, alias) ? catalogs[alias]! : alias,
    };
  }
  return new N6kDuckDB({
    bundle: duckdbBundle,
    sockets,
    databases,
  });
}

export default function Root({
  children,
  data = {},
  tokens = {},
  catalogs = {},
  oidc = [],
  client,
  server,
  search = null,
}: {
  children: ReactNode;
  data?: Record<string, string>;
  tokens?: Record<string, string>;
  catalogs?: Record<string, string>;
  oidc?: string[];
  client?: QueryClient;
  // Server render: replaces the browser engine's connect and metadataFns; status stays the browser engine's so markup matches the client.
  // Catalog states come from metadataFns.catalogs; see serverN6k (@n6k.io/db) for how they match the client's read keys.
  server?: { connect: Connect; metadataFns?: MetadataFns };
  search?: string | null;
}) {
  const [signingIn, setSigningIn] = useState<ReadonlySet<string>>(new Set());
  const [duckdb] = useState(() =>
    engine(data, tokens, catalogs, oidc, (alias, waiting) =>
      setSigningIn((prev) => {
        if (prev.has(alias) === waiting) return prev;
        const next = new Set(prev);
        if (waiting) next.add(alias);
        else next.delete(alias);
        return next;
      }),
    ),
  );
  const { connStatus, errors } = useSyncExternalStore(
    duckdb.subscribe,
    duckdb.getSnapshot,
    duckdb.getSnapshot,
  );
  const status = Object.fromEntries(
    Object.keys(data).map((alias): [string, DataState] => [
      alias,
      signingIn.has(alias)
        ? "sign-in"
        : Object.hasOwn(errors, alias)
          ? "error"
          : (connStatus[alias] ?? "connecting"),
    ]),
  );
  return (
    <QueryProvider client={client}>
      <DuckDBProvider
        connect={server?.connect ?? duckdb.connect}
        metadataFns={server?.metadataFns ?? duckdb.metadataFns}
      >
        <DataStatusContext value={status}>
          <SearchContext value={search}>
            <DuckDBConnectionGuard>{children}</DuckDBConnectionGuard>
          </SearchContext>
        </DataStatusContext>
      </DuckDBProvider>
    </QueryProvider>
  );
}
