import { readFile } from "node:fs/promises";
import { PANEL_DEV_HOST, PANEL_LOADER } from "../../paths";
import { codeOf } from "../../errors";
import {
  LOADING_MARKUP,
  PANEL_MESSAGE_CSS,
  STATUS_ID,
} from "../../render/panel-message";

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

export const inlineScript = (code: string) =>
  code.replaceAll("</script", String.raw`<\/script`);

// The /dev/panel host's script (dev-host.ts).
export const devHostScript = (dev: boolean) =>
  bundled(dev, PANEL_DEV_HOST, "devHost");

let html: Promise<string> | undefined;

// Self-contained like the SDK's examples: the view connects to the host before anything loads from this server.
// The first success is cached for the process; later `dev` values are ignored.
export function panelHtml(dev: boolean): Promise<string> {
  html ??= bundled(dev, PANEL_LOADER, "loader").then(
    (loader) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <style>${PANEL_MESSAGE_CSS}</style>
  </head>
  <body>
    <div id="${STATUS_ID}">${LOADING_MARKUP}</div>
    <div id="root"></div>
    <script type="module">${inlineScript(loader)}</script>
  </body>
</html>`,
    (err: unknown) => {
      html = undefined;
      throw err;
    },
  );
  return html;
}
