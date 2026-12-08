import path from "node:path";
import type { Plugin, PluginOption } from "vite";
import react from "@vitejs/plugin-react";
import { MDX_PAGE } from "@n6k.io/build/pipeline";
import { SSR_STYLE_ATTR } from "./request";

import { cssReads, invalidateCss, pageCss } from "./css";
import { SERVE_ROOT, SRC_DIR } from "./paths";

export type DataSources = {
  data: Record<string, string>;
  tokens: Record<string, string>;
  catalogs?: Record<string, string>;
};

export type LayoutProps = {
  page: string;
  title?: string;
  source: string;
};

export type PageSource = {
  key: string;
  file: string;
  layout: string;
  layoutProps: LayoutProps;
  dataSources: () => DataSources;
};

const ENTRY = "\0n6k-entry:";
const CSS = "\0n6k-css:";
const CSS_IMPORT = "virtual:n6k-css:";

export function entryId(key: string): string {
  return ENTRY + encodeURIComponent(key);
}

export function cssId(key: string): string {
  return `${CSS + encodeURIComponent(key)}.css`;
}

export function entryUrl(key: string): string {
  return `/@id/${entryId(key).replace("\0", "__x00__")}`;
}

function keyOf(id: string, prefix: string): string {
  return decodeURIComponent(id.slice(prefix.length).replace(/\.css$/, ""));
}

// Carries no page content: the page itself is gated data (PAGE_PREFIX) and
// this module is served to anyone.
function entryModule(page: PageSource): string {
  return `import Layout from ${JSON.stringify(page.layout)};
import { mount } from ${JSON.stringify(path.join(SRC_DIR, "page-client.tsx"))};
import ${JSON.stringify(`${CSS_IMPORT}${encodeURIComponent(page.key)}.css`)};
document.querySelector(${JSON.stringify(`style[${SSR_STYLE_ATTR}]`)})?.remove();
void mount(${JSON.stringify(page.key)}, Layout, import.meta.hot);
`;
}

// Pages live outside SERVE_ROOT and may lack their own node_modules; bare
// imports retry from SRC_DIR.
function resolveFallback(): Plugin {
  const fromServe = path.join(SRC_DIR, "root.tsx");
  return {
    name: "n6k-resolve-fallback",
    enforce: "pre",
    async resolveId(source, importer, options) {
      if (!importer || importer.startsWith(SERVE_ROOT + path.sep)) return;
      if (/^[./\0]|^[a-z]+:/i.test(source) || path.isAbsolute(source)) return;
      const own = await this.resolve(source, importer, {
        ...options,
        skipSelf: true,
      });
      return (
        own ?? this.resolve(source, fromServe, { ...options, skipSelf: true })
      );
    },
  };
}

function pages(page: (key: string) => PageSource | undefined): Plugin {
  const find = (key: string): PageSource => {
    const found = page(key);
    if (!found) throw new Error(`no page ${JSON.stringify(key)}`);
    return found;
  };
  return {
    name: "n6k-pages",
    resolveId(source) {
      if (source.startsWith(ENTRY)) return source;
      if (source.startsWith(CSS_IMPORT))
        return CSS + source.slice(CSS_IMPORT.length);
    },
    load(id) {
      if (id.startsWith(ENTRY)) return entryModule(find(keyOf(id, ENTRY)));
      if (id.startsWith(CSS)) {
        const { file, layout } = find(keyOf(id, CSS));
        return pageCss(file, layout);
      }
    },
    hotUpdate({ file, modules }) {
      invalidateCss(file);
      if (this.environment.name !== "client") return;
      const graph = this.environment.moduleGraph;
      const css = [...graph.idToModuleMap.values()].filter((mod) => {
        if (!mod.id?.startsWith(CSS)) return false;
        const source = page(keyOf(mod.id, CSS));
        return (
          source !== undefined && cssReads(source.file, source.layout, file)
        );
      });
      if (css.length === 0) return;
      for (const mod of css) graph.invalidateModule(mod);
      return [...modules, ...css];
    },
  };
}

export const N6K_RESOLVE = { dedupe: ["react", "react-dom"] };

// A dependency first seen after startup makes Vite reload every open page; the MCP panel's
// host-written document comes back empty from a reload. `include` lists what the scan misses.
export const N6K_OPTIMIZE_DEPS = {
  entries: [
    path.join(SRC_DIR, "root.tsx"),
    path.join(SRC_DIR, "mdx-components.tsx"),
    path.join(SRC_DIR, "page-client.tsx"),
    MDX_PAGE,
  ],
  include: [
    "react",
    "react-dom/client",
    "react/jsx-dev-runtime",
    "shiki",
    "@tanstack/react-query",
    "lucide-react",
  ],
};

export function n6kServePlugins(
  page: (key: string) => PageSource | undefined,
): PluginOption[] {
  return [resolveFallback(), pages(page), react()];
}

export { RELOAD_EVENT, SSR_STYLE_ATTR } from "./request";
