import path from "node:path";
import { RENDER_DIR, SSR_DIST } from "../paths";
import type { Layout as PageLayout, PageView } from "./page-view";
import type Root from "./root";

type SsrModules = {
  Root: typeof Root;
  View: typeof PageView;
  Layout: PageLayout;
};

// Loads the modules a server render runs, the layout given by its source path.
export type SsrLoader = (layout: string) => Promise<SsrModules>;

// The modules `bun run build` writes to SSR_DIST.
export const builtModules: SsrLoader = async (layout) => {
  const relative = path.relative(RENDER_DIR, layout);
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
