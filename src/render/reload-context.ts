import { createContext, useContext } from "react";

// Set by mount in the panel, which has no browser reload.
export const ReloadContext = createContext<(() => Promise<void>) | undefined>(
  undefined,
);

export function useReload(): (() => Promise<void>) | undefined {
  return useContext(ReloadContext);
}
