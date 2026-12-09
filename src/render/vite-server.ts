import path from "node:path";
import {
  createServer,
  isRunnableDevEnvironment,
  type ViteDevServer,
} from "vite";
import { readFile } from "node:fs/promises";
import { clientSource } from "../http/client-route";
import type { PageEvents } from "../http/events-route";
import { RENDER_DIR, SERVE_NODE_MODULES, SERVE_ROOT, SRC_DIR } from "../paths";
import type { Server as HttpServer } from "node:http";
import type { Site } from "../http/server";
import type { PageRender } from "../http/site-route";
import { fillHtml, htmlSource } from "./html";
import type { SsrLoader } from "./ssr-modules";
import { stderrLogger } from "./vite-log";
import { N6K_OPTIMIZE_DEPS, N6K_RESOLVE, n6kServePlugins } from "./vite-plugin";

export function viteModules(vite: ViteDevServer): SsrLoader {
  return async (layout) => {
    const env = vite.environments.ssr;
    if (!isRunnableDevEnvironment(env))
      throw new Error("vite: the ssr environment cannot run modules");
    const [root, view, chosen] = await Promise.all([
      env.runner.import(path.join(RENDER_DIR, "root.tsx")),
      env.runner.import(path.join(RENDER_DIR, "page-view.tsx")),
      env.runner.import(layout),
    ]);
    return { Root: root.default, View: view.PageView, Layout: chosen.default };
  };
}

// The URL Vite serves a file under SERVE_ROOT at.
const servedPath = (file: string) =>
  "/" + path.relative(SERVE_ROOT, file).split(path.sep).join("/");

const servedAt = (file: string) => JSON.stringify(servedPath(file));

const PREAMBLE = path.join(SRC_DIR, "mcp", "app", "preamble.ts");

// Transformed per request so edits show; filled after, so Vite never rewrites URLs inside the fills.
export function viteRender(vite: ViteDevServer): PageRender {
  return {
    load: viteModules(vite),
    html: async (name, fills) => {
      const source = htmlSource(name);
      const raw = await readFile(source, "utf8");
      return fillHtml(
        await vite.transformIndexHtml(servedPath(source), raw),
        fills,
      );
    },
    // The preamble stands in for what transformIndexHtml adds to a page.
    start: (layout) =>
      `import ${servedAt(PREAMBLE)};\nexport { start } from ${servedAt(clientSource(layout))};\n`,
  };
}

// --dev: Vite, mounted on server, serves the client from source with hot reload.
export async function viteDev(
  server: HttpServer,
  site: Site,
  events: PageEvents,
): Promise<{ vite: ViteDevServer; render: PageRender }> {
  const vite = await createServer({
    root: SERVE_ROOT,
    cacheDir: process.env.N6K_VITE_CACHE_DIR,
    configFile: false,
    envDir: false,
    publicDir: false,
    appType: "custom",
    clearScreen: false,
    customLogger: stderrLogger("info"),
    plugins: n6kServePlugins((file) => events.cssChanged(file)),
    resolve: N6K_RESOLVE,
    optimizeDeps: N6K_OPTIMIZE_DEPS,
    server: {
      middlewareMode: true,
      hmr: { server },
      // listen.ts runs its CORS and host checks before Vite on HTTP requests; HMR WebSocket upgrades bypass them.
      cors: false,
      allowedHosts: true,
      fs: { allow: [SERVE_ROOT, ...SERVE_NODE_MODULES] },
    },
  });
  return { vite, render: viteRender(vite) };
}
