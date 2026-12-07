import { PANEL_FLAG } from "./mcp-app/panel-flag";
import { VIEW_KEY_HEADER } from "./query-wire";

// In the MCP panel the page runs on the host's origin: n6k-serve's routes must
// be addressed on the server that served this module, with the view key.
export function serverUrl(path: string): string {
  return new URL(path, import.meta.url).href;
}

export function viewHeaders(): Record<string, string> {
  const key: unknown = Reflect.get(globalThis, PANEL_FLAG);
  return typeof key === "string" ? { [VIEW_KEY_HEADER]: key } : {};
}
