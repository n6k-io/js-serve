import { useEffect, useState, type ReactNode } from "react";
import { duckdbBundle } from "virtual:n6k-duckdb-bundle";
import type { OpenedDuckDB } from "@n6k.io/db";
import type { Connect, MetadataFns } from "@n6k.io/ui/duckdb";
import type { QueryClient } from "@tanstack/react-query";
import { DataTree, type DataState } from "../data/tree";
import { panelHost } from "../mcp/app/panel-host";
import { serverUrl, viewHeaders } from "./page-origin";
import { openPageDuckDB } from "./page-duckdb";
import type { Source } from "./page-view";
import { LOGOUT_PATH, STATUS_PREFIX, type PageStatus } from "../auth/sign-in";

function route(prefix: string, page: string): string {
  return serverUrl(prefix + encodeURIComponent(page));
}

// The panel cannot reload into its page: its loader signs out and waits for the
// next sign-in, and the page then reads again.
async function signOut(client: QueryClient | undefined): Promise<boolean> {
  const panel = panelHost();
  if (panel) {
    await panel.signOut();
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

export type PageDuckDB = {
  // Resolves to the error rather than rejecting.
  open: () => Promise<OpenedDuckDB | Error>;
  // Set once open settles.
  opened: () => OpenedDuckDB | Error | undefined;
  connect: Connect;
  dispose: () => void;
};

// Opened on first use, not during a server render; a dispose lets the next use open it again.
export function pageDuckDB(page: string, sources: Source[]): PageDuckDB {
  let opening: Promise<OpenedDuckDB | Error> | undefined;
  let settled: OpenedDuckDB | Error | undefined;
  const open = () =>
    (opening ??= openPageDuckDB({
      page,
      sources,
      url: serverUrl,
      headers: viewHeaders(),
      token: panelHost()?.token,
      bundle: duckdbBundle,
    }).then(
      (db) => (settled = db),
      (err: unknown) =>
        (settled = err instanceof Error ? err : new Error(String(err))),
    ));
  return {
    open,
    opened: () => settled,
    connect: () =>
      open().then((db) => {
        if (db instanceof Error) throw db;
        return db.connect();
      }),
    dispose: () => {
      const was = opening;
      opening = undefined;
      settled = undefined;
      void was?.then((db) => {
        if (!(db instanceof Error)) void db.dispose();
      });
    },
  };
}

// Reads run in the browser's DuckDB when it can run one, else on the page server's compute DuckDB.
export default function Root({
  children,
  page,
  sources,
  client,
  server,
  search = null,
  db: given,
}: {
  children: ReactNode;
  page: string;
  sources: Source[];
  client?: QueryClient;
  // Already opened, so the first render reads with its metadataFns: hydrating then finds the server render's reads.
  db?: PageDuckDB;
  // Server render: the server's engine, read in process.
  // Catalog states come from metadataFns.catalogs; see serverN6k (@n6k.io/db) for how they match the client's read keys.
  server?: { connect: Connect; metadataFns?: MetadataFns };
  search?: string | null;
}) {
  const [db] = useState(() => given ?? pageDuckDB(page, sources));
  const [opened, setOpened] = useState(db.opened);
  useEffect(() => {
    if (server) return;
    void db.open().then(setOpened);
    return db.dispose;
  }, [db, server]);
  const [version, setVersion] = useState(0);
  const pageStatus = usePageStatus(page, version);
  const status = Object.fromEntries(
    sources.map(({ alias }): [string, DataState] => [
      alias,
      opened instanceof Error
        ? "error"
        : opened === undefined || pageStatus === undefined
          ? "connecting"
          : Object.hasOwn(pageStatus.failures, alias)
            ? "error"
            : "connected",
    ]),
  );
  return (
    <DataTree
      client={client}
      connect={server?.connect ?? db.connect}
      metadataFns={
        server?.metadataFns ??
        (opened instanceof Error ? undefined : opened?.metadataFns)
      }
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
