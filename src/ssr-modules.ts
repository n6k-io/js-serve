import path from "node:path";
import { isRunnableDevEnvironment, type ViteDevServer } from "vite";
import { SRC_DIR, SSR_DIST } from "./paths";
import type { Layout as PageLayout, PageView } from "./page-view";
import type Root from "./root";

type SsrModules = {
  Root: typeof Root;
  View: typeof PageView;
  Layout: PageLayout;
};

// Loads the modules a server render runs, the layout given by its source path.
export type SsrLoader = (layout: string) => Promise<SsrModules>;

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

// The same modules from `bun run build`'s dist/ssr.
export const builtModules: SsrLoader = async (layout) => {
  const relative = path.relative(SRC_DIR, layout);
  if (relative.startsWith("..") || path.isAbsolute(relative))
    throw new Error(`ssr: no built layout for ${layout}`);
  const built = (file: string) =>
    import(path.join(SSR_DIST, file.replace(/\.tsx?$/, ".js")));
  const [root, view, chosen] = await Promise.all([
    built("root.tsx"),
    built("page-view.tsx"),
    built(relative),
  ]);
  return { Root: root.default, View: view.PageView, Layout: chosen.default };
};
