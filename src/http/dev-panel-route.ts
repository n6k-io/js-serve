import type { ServerResponse } from "node:http";
import { send, type Refused, type Serving, type Site } from "./server";
import { tokenPage } from "../auth/sign-in-route";
import { escapeHtml } from "../auth/sign-in";
import { devHostScript, inlineScript, panelHtml } from "../mcp/app/panel-html";
import { panelCsp, shown } from "../mcp/app/register";
import {
  DEV_PANEL_SETUP_ID,
  type DevPanelSetup,
} from "../mcp/app/dev-panel-setup";

export const DEV_PANEL_PATH = "/dev/panel";

const HTML = { "Content-Type": "text/html; charset=utf-8" };

// The policy a host applies from the resource's csp metadata.
function policy({
  resourceDomains,
  connectDomains,
}: ReturnType<typeof panelCsp>) {
  const res = resourceDomains.join(" ");
  return [
    "default-src 'none'",
    `script-src 'self' 'unsafe-inline' ${res}`,
    `style-src 'self' 'unsafe-inline' ${res}`,
    `img-src 'self' data: ${res}`,
    `font-src 'self' ${res}`,
    `media-src 'self' data: ${res}`,
    `connect-src ${connectDomains.join(" ")}`,
    "frame-src 'none'",
    "object-src 'none'",
  ].join("; ");
}

// The MCP panel for ?page=, under a minimal host: the panel's HTML, CSP and
// tool result are the ones set_page/show_page give a real host. Root token only.
export async function serveDevPanel(
  site: Site,
  options: Serving,
  res: ServerResponse,
  url: URL,
  port: number,
  refused: Refused,
): Promise<void> {
  if (refused()) return send(res, 403, tokenPage(url), HTML);
  if (options.auth.exchange(res, url, port)) return;
  const key = url.searchParams.get("page") ?? "";
  if (!site.page(key)) return send(res, 404, `no page ${JSON.stringify(key)}`);
  const base = new URL("/", url).href;
  const dev = options.dev ?? false;
  const [panel, host] = await Promise.all([panelHtml(dev), devHostScript(dev)]);
  const setup: DevPanelSetup = {
    html: panel.replace(
      "<head>",
      `<head><meta http-equiv="Content-Security-Policy" content="${escapeHtml(policy(panelCsp(base)))}">`,
    ),
    result: shown(base, options.auth.pageToken(key), key, `showing ${key}`),
  };
  send(
    res,
    200,
    `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>panel: ${escapeHtml(key)}</title>
  </head>
  <body>
    <script type="application/json" id="${DEV_PANEL_SETUP_ID}">${JSON.stringify(setup).replaceAll("<", String.raw`\u003c`)}</script>
    <script type="module">${inlineScript(host)}</script>
  </body>
</html>`,
    { ...HTML, "Cache-Control": "no-store" },
  );
}
