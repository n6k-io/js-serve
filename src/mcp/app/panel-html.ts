import path from "node:path";
import { readFile } from "node:fs/promises";
import { fill } from "../../render/html";
import { PANEL_DEV_HOST, PANEL_LOADER, SRC_DIR } from "../../paths";
import { codeOf } from "../../errors";
import { LOADING_MARKUP, STATUS_ID } from "../../render/panel-message";
import { ROOT_CSS_META } from "../../request";
import { escapeHtml } from "../../auth/sign-in";

async function built(file: string): Promise<string> {
  try {
    return await readFile(file, "utf8");
  } catch (err) {
    if (codeOf(err) !== "ENOENT") throw err;
    throw new Error(`no built ${file}: run bun run build, or pass --dev`, {
      cause: err,
    });
  }
}

const bundled = (
  dev: boolean,
  file: string,
  source: "loader" | "devHost",
): Promise<string> =>
  dev
    ? import("./panel-bundle").then((m) => m.bundleOne(m.PANEL_SOURCES[source]))
    : built(file);

const inlineScript = (code: string) =>
  code.replaceAll("</script", String.raw`<\/script`);

// The /dev/panel host's script (dev-host.ts).
const devHostScript = (dev: boolean) => bundled(dev, PANEL_DEV_HOST, "devHost");

const template = (name: string) =>
  readFile(path.join(SRC_DIR, "mcp", "app", name), "utf8");

// The /dev/panel host page; setup is markup.
export async function devHostHtml(
  dev: boolean,
  title: string,
  setup: string,
): Promise<string> {
  const [html, host] = await Promise.all([
    template("dev-host.html"),
    devHostScript(dev),
  ]);
  return fill(html, {
    title: escapeHtml(title),
    setup,
    host: inlineScript(host),
  });
}

let loader: Promise<string> | undefined;

// Self-contained like the SDK's examples: the view connects to the host before anything loads from this server.
// The loader is cached for the process after its first success; later `dev` values are ignored.
export async function panelHtml(
  dev: boolean,
  rootCss: string,
): Promise<string> {
  loader ??= bundled(dev, PANEL_LOADER, "loader").catch((err: unknown) => {
    loader = undefined;
    throw err;
  });
  const [html, code] = await Promise.all([template("panel.html"), loader]);
  return fill(html, {
    "root-css": `<meta name="${ROOT_CSS_META}" content="${escapeHtml(rootCss)}" />`,
    status: `<div id="${STATUS_ID}">${LOADING_MARKUP}</div>`,
    loader: inlineScript(code),
  });
}
