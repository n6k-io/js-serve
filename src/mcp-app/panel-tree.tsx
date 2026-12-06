import type { ReactNode } from "react";
import { serverN6k } from "@n6k.io/db";
import type { QueryClient } from "@tanstack/react-query";
import { DataTree, type DataState } from "../data-tree";
import { QUERY_PREFIX, httpConnection } from "../query-wire";
import { PANEL_FLAG } from "./panel-flag";

export function inPanel(): boolean {
  return PANEL_FLAG in globalThis;
}

// Host panels are not cross-origin isolated, so no SharedArrayBuffer for DuckDB-wasm; queries run on the server.
export function panelTree(
  key: string,
  aliases: string[],
  client: QueryClient,
  children: ReactNode,
) {
  const url = new URL(QUERY_PREFIX + encodeURIComponent(key), import.meta.url);
  const engine = serverN6k(httpConnection(url.href), aliases);
  const status = Object.fromEntries(
    aliases.map((alias): [string, DataState] => [alias, "connected"]),
  );
  return (
    <DataTree
      client={client}
      connect={engine.connect}
      metadataFns={engine.metadataFns}
      status={status}
      search={null}
    >
      {children}
    </DataTree>
  );
}
