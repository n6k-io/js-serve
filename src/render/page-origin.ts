import { panelHost } from "../mcp/app/panel-host";
import { TOKEN_HEADER } from "../request";

// In the MCP panel the page runs on the host's origin: n6k-serve's routes must
// be addressed on the server that served this module, with the page token.
export function serverUrl(path: string): string {
  return new URL(path, import.meta.url).href;
}

export function viewHeaders(): Record<string, string> {
  const token = panelHost()?.token;
  return token ? { [TOKEN_HEADER]: token } : {};
}
