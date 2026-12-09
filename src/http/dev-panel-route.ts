import path from "node:path";
import type { ServerResponse } from "node:http";
import { send, type Refused, type Serving, type Site } from "./server";
import type { PageRender } from "./site-route";
import { RENDER_DIR } from "../paths";
import { rootCssLink } from "../render/ssr";
import { rootCssPath } from "./client-route";
import { START_PREFIX } from "../request";
import { tokenPage } from "../auth/sign-in-route";
import { escapeHtml } from "../auth/sign-in";
import { devHostScript, inlineScript, panelHtml } from "../mcp/app/panel-html";
import { panelCsp, shown } from "../mcp/app/register";
import {
  DEV_CHOOSER_DATA_ID,
  DEV_CHOOSER_PATH,
  DEV_PANEL_PATH,
  DEV_PANEL_SETUP_ID,
  PANEL_ERRORS,
  isPanelError,
  type ChooserPage,
  type DevPanelSetup,
  type PanelError,
} from "../mcp/app/dev-panel-setup";

const CHOOSER = path.join(RENDER_DIR, "client", "dev-chooser.tsx");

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

const jsonScript = (id: string, value: unknown) =>
  `<script type="application/json" id="${id}">${JSON.stringify(value).replaceAll("<", String.raw`\u003c`)}</script>`;

// The root token as ?token= becomes a session cookie; page tokens are refused.
function gated(
  options: Serving,
  res: ServerResponse,
  url: URL,
  port: number,
  refused: Refused,
): boolean {
  if (refused()) {
    send(res, 403, tokenPage(url), HTML);
    return true;
  }
  return options.auth.exchange(res, url, port);
}

function simulate(
  error: PanelError | undefined,
  result: ReturnType<typeof shown>,
  base: string,
): Pick<DevPanelSetup, "result" | "silent"> {
  switch (error) {
    case undefined: {
      return { result, silent: false };
    }
    case "no-result": {
      return { silent: false };
    }
    case "no-page": {
      return { result: { ...result, structuredContent: {} }, silent: false };
    }
    case "bad-client": {
      return {
        result: {
          ...result,
          structuredContent: {
            ...result.structuredContent,
            client: new URL(`${START_PREFIX}nope`, base).href,
          },
        },
        silent: false,
      };
    }
    case "silent-host": {
      return { silent: true };
    }
  }
}

// The MCP panel for ?page=, under a minimal host: the panel's HTML, CSP and
// tool result are the ones set_page/show_page give a real host, unless
// ?error= names one of PANEL_ERRORS for the host to get wrong. Root token only.
async function serveDevPanel(
  site: Site,
  options: Serving,
  res: ServerResponse,
  url: URL,
  port: number,
  refused: Refused,
): Promise<void> {
  if (gated(options, res, url, port, refused)) return;
  const key = url.searchParams.get("page") ?? "";
  if (!site.page(key)) return send(res, 404, `no page ${JSON.stringify(key)}`);
  const error = url.searchParams.get("error") ?? undefined;
  if (error !== undefined && !isPanelError(error))
    return send(
      res,
      400,
      `error= takes one of: ${Object.keys(PANEL_ERRORS).join(", ")}`,
    );
  const base = new URL("/", url).href;
  const dev = options.dev ?? false;
  const [panel, host] = await Promise.all([
    panelHtml(dev, new URL(rootCssPath(dev), base).href),
    devHostScript(dev),
  ]);
  const setup: DevPanelSetup = {
    html: panel.replace(
      "<head>",
      `<head><meta http-equiv="Content-Security-Policy" content="${escapeHtml(policy(panelCsp(base)))}">`,
    ),
    ...simulate(
      error,
      shown(base, options.auth.pageToken(key), key, `showing ${key}`),
      base,
    ),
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
    ${jsonScript(DEV_PANEL_SETUP_ID, setup)}
    <script type="module">${inlineScript(host)}</script>
  </body>
</html>`,
    { ...HTML, "Cache-Control": "no-store" },
  );
}

// Links to /dev/panel for every page, with an error= picked from PANEL_ERRORS.
async function serveDevChooser(
  site: Site,
  options: Serving,
  render: PageRender,
  res: ServerResponse,
  url: URL,
  port: number,
  refused: Refused,
): Promise<void> {
  if (gated(options, res, url, port, refused)) return;
  const pages: ChooserPage[] = site.list().map((key) => ({
    key,
    title: site.page(key)?.title ?? key,
  }));
  send(
    res,
    200,
    `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>panel</title>
    ${rootCssLink(render.rootCss)}
  </head>
  <body>
    <div id="root"></div>
    ${jsonScript(DEV_CHOOSER_DATA_ID, pages)}
    ${render.module(CHOOSER)}
  </body>
</html>`,
    { ...HTML, "Cache-Control": "no-store" },
  );
}

// True when it answered: DEV_PANEL_PATH or DEV_CHOOSER_PATH.
export async function serveDev(
  site: Site,
  options: Serving,
  render: PageRender,
  res: ServerResponse,
  url: URL,
  port: number,
  refused: Refused,
): Promise<boolean> {
  if (url.pathname === DEV_PANEL_PATH)
    await serveDevPanel(site, options, res, url, port, refused);
  else if (url.pathname === DEV_CHOOSER_PATH)
    await serveDevChooser(site, options, render, res, url, port, refused);
  else return false;
  return true;
}
