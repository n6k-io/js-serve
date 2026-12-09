import type { AppBridge } from "@modelcontextprotocol/ext-apps/app-bridge";

export const DEV_PANEL_SETUP_ID = "n6k-dev-panel";

// What /dev/panel hands its host script: the panel HTML under its CSP, and the tool result to send it.
export type DevPanelSetup = {
  html: string;
  result: Parameters<AppBridge["sendToolResult"]>[0];
};
