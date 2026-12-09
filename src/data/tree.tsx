import { createContext, useContext, type ReactNode } from "react";
import {
  DuckDBProvider,
  QueryProvider,
  type Connect,
  type MetadataFns,
} from "@n6k.io/ui/duckdb";
import type { QueryClient } from "@tanstack/react-query";
import { SearchContext } from "../request";

export type DataState = "connecting" | "connected" | "error";

const DataStatusContext = createContext<Record<string, DataState>>({});
const SignOutContext = createContext<(() => void) | undefined>(undefined);

export function useDataStatus(): Record<string, DataState> {
  return useContext(DataStatusContext);
}

export function useSignOut(): (() => void) | undefined {
  return useContext(SignOutContext);
}

export function DataTree({
  children,
  client,
  connect,
  metadataFns,
  status,
  search,
  signOut,
}: {
  children: ReactNode;
  client?: QueryClient;
  connect: Connect;
  metadataFns?: MetadataFns;
  status: Record<string, DataState>;
  search: string | null;
  signOut?: () => void;
}) {
  return (
    <QueryProvider client={client}>
      <DuckDBProvider connect={connect} metadataFns={metadataFns}>
        <DataStatusContext value={status}>
          <SignOutContext value={signOut}>
            <SearchContext value={search}>{children}</SearchContext>
          </SignOutContext>
        </DataStatusContext>
      </DuckDBProvider>
    </QueryProvider>
  );
}
