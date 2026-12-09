import { useEffect, useState, type ReactNode } from "react";
import { serverN6k } from "@n6k.io/db";
import type { Connect, MetadataFns } from "@n6k.io/ui/duckdb";
import type { QueryClient } from "@tanstack/react-query";
import { DataTree, type DataState } from "../data/tree";
import { PANEL_SIGN_OUT } from "../mcp/app/panel-flag";
import { serverUrl, viewHeaders } from "./page-origin";
import { QUERY_PREFIX, httpConnection } from "../data/query-wire";
import { LOGOUT_PATH, STATUS_PREFIX, type PageStatus } from "../auth/sign-in";

function route(prefix: string, page: string): string {
  return serverUrl(prefix + encodeURIComponent(page));
}

// The panel cannot reload into its page: its loader signs out and waits for the
// next sign-in, and the page then reads again.
async function signOut(client: QueryClient | undefined): Promise<boolean> {
  const panel: unknown = Reflect.get(globalThis, PANEL_SIGN_OUT);
  if (typeof panel === "function") {
    await panel();
    await client?.invalidateQueries();
    return true;
  }
  await fetch(serverUrl(LOGOUT_PATH), { method: "POST" });
  location.reload();
  return false;
}

function usePageStatus(page: string, version: number): PageStatus | undefined {
  const [status, setStatus] = useState<PageStatus>();
  useEffect(() => {
    let stopped = false;
    void fetch(route(STATUS_PREFIX, page), {
      cache: "no-store",
      headers: viewHeaders(),
    })
      .then((res) => (res.ok ? res.json() : undefined))
      .then((found: PageStatus | undefined) => {
        if (!stopped && found) setStatus(found);
      });
    return () => {
      stopped = true;
    };
  }, [page, version]);
  return status;
}

// Every read runs on the server's DuckDB for this page; the browser holds no
// data-source token.
export default function Root({
  children,
  page,
  aliases,
  client,
  server,
  search = null,
}: {
  children: ReactNode;
  page: string;
  aliases: string[];
  client?: QueryClient;
  // Server render: the server's engine, read in process instead of over HTTP.
  // Catalog states come from metadataFns.catalogs; see serverN6k (@n6k.io/db) for how they match the client's read keys.
  server?: { connect: Connect; metadataFns?: MetadataFns };
  search?: string | null;
}) {
  const [engine] = useState(() =>
    serverN6k(
      httpConnection(route(QUERY_PREFIX, page), viewHeaders()),
      aliases,
    ),
  );
  const [version, setVersion] = useState(0);
  const pageStatus = usePageStatus(page, version);
  const status = Object.fromEntries(
    aliases.map((alias): [string, DataState] => [
      alias,
      pageStatus === undefined
        ? "connecting"
        : Object.hasOwn(pageStatus.failures, alias)
          ? "error"
          : "connected",
    ]),
  );
  return (
    <DataTree
      client={client}
      connect={server?.connect ?? engine.connect}
      metadataFns={server?.metadataFns ?? engine.metadataFns}
      status={status}
      search={search}
      signOut={
        pageStatus?.signedIn
          ? () =>
              void signOut(client).then(
                (again) => again && setVersion((v) => v + 1),
              )
          : undefined
      }
    >
      {children}
    </DataTree>
  );
}
