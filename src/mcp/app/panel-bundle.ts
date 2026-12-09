import path from "node:path";
import { build, type Rollup } from "vite";
import { SERVE_ROOT, SRC_DIR } from "../../paths";
import { stderrLogger } from "../../render/vite-log";

export const PANEL_SOURCES = {
  loader: path.join(SRC_DIR, "mcp", "app", "loader.ts"),
  devHost: path.join(SRC_DIR, "mcp", "app", "dev-host.ts"),
};

// --dev: one of PANEL_SOURCES bundled from source into a single module.
export async function bundleOne(source: string): Promise<string> {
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
        input: source,
        output: { format: "es", codeSplitting: false },
      },
    },
  });
  const outputs = Array.isArray(out) ? out : [out];
  const chunk = outputs
    .flatMap((o) => ("output" in o ? o.output : []))
    .find((f): f is Rollup.OutputChunk => f.type === "chunk" && f.isEntry);
  if (!chunk) throw new Error(`${source}: no entry chunk`);
  return chunk.code;
}
