import {
  AppBridge,
  PostMessageTransport,
} from "@modelcontextprotocol/ext-apps/app-bridge";
import {
  DEV_HOST_COUNTS,
  DEV_PANEL_SETUP_ID,
  type DevPanelSetup,
} from "./dev-panel-setup";

const setupText = document.querySelector(`#${DEV_PANEL_SETUP_ID}`)?.textContent;
if (!setupText) throw new Error(`n6k: no #${DEV_PANEL_SETUP_ID}`);
const { html, result, silent }: DevPanelSetup = JSON.parse(setupText);

// No allow-same-origin: the panel runs on an opaque origin, cross-origin to the page server as under a real host.
const frame = document.createElement("iframe");
frame.sandbox.add("allow-scripts");
frame.srcdoc = html;
frame.style.cssText = "position:fixed;inset:0;width:100%;height:100%;border:0";
document.body.append(frame);

const bridge = new AppBridge(
  null,
  { name: "n6k dev panel", version: "1" },
  { openLinks: {}, logging: {} },
);
bridge.onopenlink = async ({ url }) => {
  window.open(url, "_blank", "noopener");
  return {};
};
// Read by scripts/panel-check.
const counts = { inits: 0, resultsSent: 0 };
Reflect.set(globalThis, DEV_HOST_COUNTS, counts);
bridge.oninitialized = () => {
  counts.inits++;
  if (result)
    void bridge.sendToolResult(result).then(() => counts.resultsSent++);
};
const view = frame.contentWindow;
if (!view) throw new Error("n6k: panel frame has no window");
if (!silent) await bridge.connect(new PostMessageTransport(view, view));
