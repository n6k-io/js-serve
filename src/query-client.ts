import { QueryClient } from "@tanstack/react-query";

// Reads go stale by catalog version in their keys or by invalidation, never by time:
// useSuspenseQuery's 1s minimum staleTime would refetch hydrated server reads on mount.
export function newQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
}
