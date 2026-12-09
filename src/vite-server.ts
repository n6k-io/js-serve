import path from "node:path";
import {
  createServer,
  isRunnableDevEnvironment,
  type ViteDevServer,
} from "vite";
import { clientSource } from "./client-route";
import type { PageEvents } from "./events-route";
import { SERVE_NODE_MODULES, SERVE_ROOT, SRC_DIR } from "./paths";
import {
  routeHandler,
  type Listening,
  type Serving,
  type Site,
} from "./server";
import type { ServerData } from "./server-data";
import type { PageRender } from "./site-route";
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
      env.runner.import(path.join(SRC_DIR, "root.tsx")),
      env.runner.import(path.join(SRC_DIR, "page-view.tsx")),
      env.runner.import(layout),
    ]);
    return { Root: root.default, View: view.PageView, Layout: chosen.default };
  };
}

// The URL Vite serves a file under SERVE_ROOT at.
const servedAt = (file: string) =>
  JSON.stringify(
    "/" + path.relative(SERVE_ROOT, file).split(path.sep).join("/"),
  );

const PREAMBLE = path.join(SRC_DIR, "mcp-app", "preamble.ts");

export function viteRender(vite: ViteDevServer): PageRender {
  return {
    load: viteModules(vite),
    shell: (pathname, page) =>
      vite.transformIndexHtml(
        pathname,
        shell(
          page,
          `<script type="module" src="${entryUrl(page.key)}"></script>`,
        ),
      ),
    // The preamble stands in for what transformIndexHtml adds to a page.
    start: (layout) =>
      `import ${servedAt(PREAMBLE)};\nexport { start } from ${servedAt(clientSource(layout))};\n`,
  };
}

// --dev: Vite serves the client from source with hot reload, for working on serve itself.
export async function startViteServer(
  site: Site,
  options: Serving,
  data: ServerData,
  events: PageEvents,
): Promise<Listening> {
  const vite = await createServer({
    root: SERVE_ROOT,
    cacheDir: process.env.N6K_VITE_CACHE_DIR,
    configFile: false,
    envDir: false,
    publicDir: false,
    appType: "custom",
    clearScreen: false,
    customLogger: stderrLogger("info"),
    plugins: [
      {
        name: "n6k-serve-routes",
        configureServer(server) {
          const handle = routeHandler(
            site,
            options,
            data,
            events,
            viteRender(server),
          );
          server.middlewares.use((req, res, next) => {
            handle(req, res, next).catch(next);
          });
        },
      },
      ...n6kServePlugins(site.page, (file) => events.cssChanged(file)),
    ],
    resolve: N6K_RESOLVE,
    optimizeDeps: N6K_OPTIMIZE_DEPS,
    server: {
      host: options.hostname,
      port: options.port,
      strictPort: true,
      ...(options.origins.length > 0 && {
        cors: {
          origin: options.origins.includes("*") ? "*" : options.origins,
        },
      }),
      fs: { allow: [SERVE_ROOT, ...SERVE_NODE_MODULES] },
    },
  });
  await vite.listen();
  const address = vite.httpServer?.address();
  if (!address || typeof address === "string")
    throw new Error("vite: no TCP address after listen");
  const { port } = address;
  return {
    url: vite.resolvedUrls?.local[0] ?? `http://${options.hostname}:${port}/`,
    port,
    vite,
    load: viteModules(vite),
    close: () => vite.close(),
  };
}
