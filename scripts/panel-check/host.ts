import {
  AppBridge,
  PostMessageTransport,
} from "@modelcontextprotocol/ext-apps/app-bridge";
type Setup = {
  sandboxUrl: string;
  html: string;
  csp: unknown;
  // Absent: the host never sends one.
  result?: Parameters<AppBridge["sendToolResult"]>[0];
};

declare global {
  interface Window {
    __setup: Setup;
    __host: { inits: number; resultSent: number; errors: string[] };
  }
}

const { sandboxUrl, html, csp, result } = window.__setup;
const state = { inits: 0, resultSent: 0, errors: [] as string[] };
window.__host = state;

const outer = document.createElement("iframe");
outer.src = sandboxUrl;
outer.style.cssText = "width:100%;height:90vh;border:0";
document.body.append(outer);

window.addEventListener("message", (event) => {
  const data: unknown = event.data;
  if (
    event.source !== outer.contentWindow ||
    typeof data !== "object" ||
    data === null ||
    !("method" in data) ||
    data.method !== "ui/notifications/sandbox-proxy-ready"
  )
    return;
  outer.contentWindow?.postMessage(
    {
      jsonrpc: "2.0",
      method: "ui/notifications/sandbox-resource-ready",
      params: { html, csp },
    },
    "*",
  );
});

const bridge = new AppBridge(
  null,
  { name: "panel-check", version: "0" },
  { openLinks: {}, logging: {} },
);
bridge.oninitialized = () => {
  state.inits++;
  if (!result) return;
  void bridge
    .sendToolResult(result)
    .then(() => state.resultSent++)
    .catch((err: unknown) => state.errors.push(String(err)));
};
await bridge.connect(
  new PostMessageTransport(outer.contentWindow!, outer.contentWindow!),
);
