import path from "node:path";
import { build, type Rollup } from "vite";
import { SERVE_ROOT, SRC_DIR } from "../paths";
import { stderrLogger } from "../vite-log";

const LOADER = path.join(SRC_DIR, "mcp-app", "loader.ts");

async function bundleLoader(): Promise<string> {
  const out = await build({
    root: SERVE_ROOT,
    configFile: false,
    envDir: false,
    publicDir: false,
    // Also keeps Vite's build progress, which bypasses the logger, off stdout.
    logLevel: "warn",
    customLogger: stderrLogger("warn"),
    mode: "production",
    build: {
      write: false,
      minify: true,
      modulePreload: false,
      rolldownOptions: {
        input: LOADER,
        output: { format: "es", codeSplitting: false },
      },
    },
  });
  const outputs = Array.isArray(out) ? out : [out];
  const chunk = outputs
    .flatMap((o) => ("output" in o ? o.output : []))
    .find((f): f is Rollup.OutputChunk => f.type === "chunk" && f.isEntry);
  if (!chunk) throw new Error("panel loader: no entry chunk");
  return chunk.code;
}

let html: Promise<string> | undefined;

// Self-contained like the SDK's examples: the view connects to the host before anything loads from this server.
export function panelHtml(): Promise<string> {
  html ??= bundleLoader().then(
    (code) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
  </head>
  <body>
    <div id="root"></div>
    <script type="module">${code.replaceAll("</script", String.raw`<\/script`)}</script>
  </body>
</html>`,
    (err: unknown) => {
      html = undefined;
      throw err;
    },
  );
  return html;
}
