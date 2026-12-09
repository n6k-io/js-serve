import { PANEL_FLAG } from "../mcp/app/panel-flag";
import { TOKEN_HEADER } from "../request";

// In the MCP panel the page runs on the host's origin: n6k-serve's routes must
// be addressed on the server that served this module, with the page token.
export function serverUrl(path: string): string {
  return new URL(path, import.meta.url).href;
}

export function viewHeaders(): Record<string, string> {
  const key: unknown = Reflect.get(globalThis, PANEL_FLAG);
  return typeof key === "string" ? { [TOKEN_HEADER]: key } : {};
}
