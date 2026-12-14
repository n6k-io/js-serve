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

type PageDuckDB = {
  open: () => Promise<OpenedDuckDB>;
  connect: Connect;
  dispose: () => void;
};

// Opened on first use, not during a server render; a dispose lets the next use open it again.
function pageDuckDB(
  page: string,
  sources: Source[],
  onOpen: (opened: OpenedDuckDB | Error) => void,
): PageDuckDB {
  let opening: Promise<OpenedDuckDB> | undefined;
  const open = () =>
    (opening ??= openPageDuckDB({
      page,
      sources,
      url: serverUrl,
      headers: viewHeaders(),
      token: panelHost()?.token,
      bundle: duckdbBundle,
    }).then(
      (opened) => {
        onOpen(opened);
        return opened;
      },
      (err: unknown) => {
        onOpen(err instanceof Error ? err : new Error(String(err)));
        throw err;
      },
    ));
  return {
    open,
    connect: () => open().then((db) => db.connect()),
    dispose: () => {
      const opened = opening;
      opening = undefined;
      void opened?.then(
        (db) => db.dispose(),
        () => {},
      );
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
}: {
  children: ReactNode;
  page: string;
  sources: Source[];
  client?: QueryClient;
  // Server render: the server's engine, read in process.
  // Catalog states come from metadataFns.catalogs; see serverN6k (@n6k.io/db) for how they match the client's read keys.
  server?: { connect: Connect; metadataFns?: MetadataFns };
  search?: string | null;
}) {
  const [opened, setOpened] = useState<OpenedDuckDB | Error>();
  const [db] = useState(() => pageDuckDB(page, sources, setOpened));
  useEffect(() => {
    if (server) return;
    db.open().catch(() => {});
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
