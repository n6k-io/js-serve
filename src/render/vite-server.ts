import path from "node:path";
import {
  createServer,
  isRunnableDevEnvironment,
  type ViteDevServer,
} from "vite";
import { ROOT_CSS_SOURCE, clientSource } from "../http/client-route";
import type { PageEvents } from "../http/events-route";
import { RENDER_DIR, SERVE_NODE_MODULES, SERVE_ROOT, SRC_DIR } from "../paths";
import type { Server as HttpServer } from "node:http";
import type { Site } from "../http/server";
import type { PageRender } from "../http/site-route";
import { shell } from "./ssr";
import type { SsrLoader } from "./ssr-modules";
import { stderrLogger } from "./vite-log";
import {
  N6K_OPTIMIZE_DEPS,
  N6K_RESOLVE,
  entryUrl,
  n6kServePlugins,
} from "./vite-plugin";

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
const servedAt = (file: string) =>
  "/" + path.relative(SERVE_ROOT, file).split(path.sep).join("/");

const PREAMBLE = path.join(SRC_DIR, "mcp", "app", "preamble.ts");

export function viteRender(vite: ViteDevServer): PageRender {
  const rootCss = servedAt(ROOT_CSS_SOURCE);
  return {
    load: viteModules(vite),
    rootCss,
    shell: (pathname, page) =>
      vite.transformIndexHtml(
        pathname,
        shell(
          page,
          `<script type="module" src="${entryUrl(page.key)}"></script>`,
          rootCss,
        ),
      ),
    // The preamble stands in for what transformIndexHtml adds to a page.
    start: (layout) =>
      `import ${JSON.stringify(servedAt(PREAMBLE))};\nexport { start } from ${JSON.stringify(servedAt(clientSource(layout)))};\n`,
    module: (source) =>
      `<script type="module">import ${JSON.stringify(servedAt(PREAMBLE))};\nimport ${JSON.stringify(servedAt(source))};</script>`,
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
    plugins: n6kServePlugins(site.page, (file) => events.cssChanged(file)),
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
