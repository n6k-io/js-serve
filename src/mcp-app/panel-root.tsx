import { createContext, useContext, useState, type ReactNode } from "react";
import { serverN6k, type WsStatus } from "@n6k.io/db";
import { DuckDBProvider, QueryProvider } from "@n6k.io/ui/duckdb";
import { DuckDBConnectionGuard } from "@n6k.io/runtime";
import type { QueryClient } from "@tanstack/react-query";
import { SearchContext } from "../request";
import { panelConnection } from "./connect";

// Stands in for src/root.tsx in the panel bundle: same tree, no browser DuckDB (wasm is blocked in the panel).

export type DataState = WsStatus | "connecting" | "sign-in";

const DataStatusContext = createContext<Record<string, DataState>>({});

export function useDataStatus(): Record<string, DataState> {
  return useContext(DataStatusContext);
}

export default function PanelRoot({
  children,
  client,
  aliases,
}: {
  children: ReactNode;
  client: QueryClient;
  aliases: string[];
}) {
  const [engine] = useState(() => serverN6k(panelConnection(), aliases));
  const status = Object.fromEntries(
    aliases.map((alias): [string, DataState] => [alias, "connected"]),
  );
  return (
    <QueryProvider client={client}>
      <DuckDBProvider connect={engine.connect} metadataFns={engine.metadataFns}>
        <DataStatusContext value={status}>
          <SearchContext value={null}>
            <DuckDBConnectionGuard>{children}</DuckDBConnectionGuard>
          </SearchContext>
        </DataStatusContext>
      </DuckDBProvider>
    </QueryProvider>
  );
}
