import { readFile } from "node:fs/promises";
import { PANEL_LOADER } from "../../paths";
import { codeOf } from "../../errors";
import {
  LOADING_MARKUP,
  PANEL_MESSAGE_CSS,
  STATUS_ID,
} from "../../render/panel-message";

async function builtLoader(): Promise<string> {
  try {
    return await readFile(PANEL_LOADER, "utf8");
  } catch (err) {
    if (codeOf(err) !== "ENOENT") throw err;
    throw new Error(
      `no built panel loader at ${PANEL_LOADER}: run bun run build, or pass --dev`,
      { cause: err },
    );
  }
}

let html: Promise<string> | undefined;

// Self-contained like the SDK's examples: the view connects to the host before anything loads from this server.
// The first success is cached for the process; later `dev` values are ignored.
export function panelHtml(dev: boolean): Promise<string> {
  html ??= (
    dev ? import("./panel-bundle").then((m) => m.bundleLoader()) : builtLoader()
  ).then(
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
    <script type="module">${loader.replaceAll("</script", String.raw`<\/script`)}</script>
  </body>
</html>`,
    (err: unknown) => {
      html = undefined;
      throw err;
    },
  );
  return html;
}
