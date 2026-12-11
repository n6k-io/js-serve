import type { McpUiHostCapabilities } from "@modelcontextprotocol/ext-apps";

export type PanelHost = {
  token: string;
  // Opens in a browser: the token is traded for a cookie there.
  pageUrl: string;
  // Signs out, shows the sign-in card until signed in again, then resolves.
  signOut: () => Promise<void>;
  sendMessage?: (text: string) => Promise<void>;
  downloadFile?: (name: string, text: string) => Promise<void>;
};

type HostCalls = Required<Pick<PanelHost, "sendMessage" | "downloadFile">>;

export function panelHostFor(
  capabilities: McpUiHostCapabilities | undefined,
  base: Omit<PanelHost, keyof HostCalls>,
  calls: HostCalls,
): PanelHost {
  return {
    ...base,
    ...(capabilities?.message && { sendMessage: calls.sendMessage }),
    ...(capabilities?.downloadFile && { downloadFile: calls.downloadFile }),
  };
}

export function openInBrowserMessage(title: string, pageUrl: string): string {
  return `Open the n6k page "${title}" in my browser: ${pageUrl}`;
}

declare global {
  // Set by the loader before the page module is imported; absent outside the panel.
  var __n6kPanel: PanelHost | undefined;
}

export function panelHost(): PanelHost | undefined {
  return globalThis.__n6kPanel;
}
