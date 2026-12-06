import { createContext, useContext, type ReactNode } from "react";
import type { WsStatus } from "@n6k.io/db";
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

export function DataTree({
  children,
  client,
  connect,
  metadataFns,
  status,
  search,
}: {
  children: ReactNode;
  client?: QueryClient;
  connect: Connect;
  metadataFns?: MetadataFns;
  status: Record<string, DataState>;
  search: string | null;
}) {
  return (
    <QueryProvider client={client}>
      <DuckDBProvider connect={connect} metadataFns={metadataFns}>
        <DataStatusContext value={status}>
          <SearchContext value={search}>
            <DuckDBConnectionGuard>{children}</DuckDBConnectionGuard>
          </SearchContext>
        </DataStatusContext>
      </DuckDBProvider>
    </QueryProvider>
  );
}
