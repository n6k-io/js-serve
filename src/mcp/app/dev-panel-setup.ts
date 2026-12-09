import type { AppBridge } from "@modelcontextprotocol/ext-apps/app-bridge";

export const DEV_PANEL_PATH = "/dev/panel";
export const DEV_CHOOSER_PATH = "/dev/panel/choose";
export const DEV_PANEL_SETUP_ID = "n6k-dev-panel";
export const DEV_CHOOSER_DATA_ID = "n6k-dev-chooser";
// The dev host's { inits, resultsSent } on globalThis.
export const DEV_HOST_COUNTS = "__n6kDevHost";

// `error=` values: what the host gets wrong, and what each one simulates.
export const PANEL_ERRORS = {
  "no-result": "The host never sends a tool result",
  "no-page": "The tool result carries no page",
  "bad-client": "The page client does not load",
  "silent-host": "The host never answers the panel",
} as const;

export type PanelError = keyof typeof PANEL_ERRORS;

export const isPanelError = (value: string): value is PanelError =>
  Object.hasOwn(PANEL_ERRORS, value);

// What /dev/panel hands its host script: the panel HTML under its CSP, the
// tool result to send it (none: never sent), and whether to answer the panel.
export type DevPanelSetup = {
  html: string;
  result?: Parameters<AppBridge["sendToolResult"]>[0];
  silent: boolean;
};

export type ChooserPage = { key: string; title: string };
