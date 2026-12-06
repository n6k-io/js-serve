import path from "node:path";
import { realpathSync } from "node:fs";
import type { Plugin, PluginOption } from "vite";
import react from "@vitejs/plugin-react";
import { compileN6kMdx } from "@n6k.io/build/pipeline";
import { buildCss } from "./css";
import { SERVE_ROOT, SRC_DIR } from "./paths";

export type RootProps = {
  data: Record<string, string>;
  tokens: Record<string, string>;
  catalogs?: Record<string, string>;
  oidc?: string[];
};

export type LayoutProps = {
  app?: string;
  page: string;
  pages?: string[];
  source: string;
};

export type PageSource = {
  key: string;
  file: string;
  layout: string;
  layoutProps: LayoutProps;
  rootProps: () => RootProps;
};

const ENTRY = "\0n6k-entry:";
const CSS = "\0n6k-css:";
const CSS_IMPORT = "virtual:n6k-css:";
export const RELOAD_EVENT = "n6k:reload";
// Marks the shell's inlined CSS, removed once the entry's own CSS import has applied.
export const SSR_STYLE_ATTR = "data-n6k-ssr";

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

function entryModule(page: PageSource): string {
  const key = JSON.stringify(page.key);
  return `import { createElement } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import { hydrate } from "@tanstack/react-query";
import Root from ${JSON.stringify(path.join(SRC_DIR, "root.tsx"))};
import { inPanel, panelTree } from ${JSON.stringify(path.join(SRC_DIR, "mcp-app", "panel-tree.tsx"))};
import { newQueryClient } from ${JSON.stringify(path.join(SRC_DIR, "query-client.ts"))};
import { CLIENT_DATA, STATE_ID } from ${JSON.stringify(path.join(SRC_DIR, "request.ts"))};
import Layout from ${JSON.stringify(page.layout)};
import Page from ${JSON.stringify(page.file)};
import ${JSON.stringify(`${CSS_IMPORT}${encodeURIComponent(page.key)}.css`)};
document.querySelector(${JSON.stringify(`style[${SSR_STYLE_ATTR}]`)})?.remove();
const client = newQueryClient();
const state = document.getElementById(STATE_ID);
if (state) hydrate(client, JSON.parse(state.textContent));
const props = ${JSON.stringify(page.rootProps())};
const content = createElement(Layout, ${JSON.stringify(page.layoutProps)}, createElement(Page));
const tree = inPanel()
  ? panelTree(${key}, Object.keys(props.data), client, content)
  : createElement(Root, { ...props, client }, content);
const container = document.getElementById("root");
const onRecoverableError = (error) => {
  if (!String(error?.message).includes(CLIENT_DATA)) reportError(error);
};
if (container.hasChildNodes()) hydrateRoot(container, tree, { onRecoverableError });
else createRoot(container).render(tree);
import.meta.hot?.on(${JSON.stringify(RELOAD_EVENT)}, (key) => {
  if (key === ${key}) location.reload();
});
`;
}

// Vite reports watcher events against real paths.
function realPath(file: string): string {
  try {
    return realpathSync(file);
  } catch {
    return file;
  }
}

// Pages live outside SERVE_ROOT and may lack their own node_modules; bare
// imports retry from SRC_DIR, as esbuild's nodePaths did.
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

function mdx(): Plugin {
  const mdxComponents = path.join(SRC_DIR, "mdx-components.tsx");
  return {
    name: "n6k-mdx",
    enforce: "pre",
    async transform(code, id) {
      const file = id.split("?", 1)[0]!;
      if (!file.endsWith(".mdx")) return;
      const { code: out } = await compileN6kMdx(code, {
        slug: path.basename(file),
        mdxComponents,
      });
      return { code: out, map: null };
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
        return buildCss(file, layout);
      }
    },
    hotUpdate({ file, modules }) {
      if (this.environment.name !== "client") return;
      const graph = this.environment.moduleGraph;
      const css = [...graph.idToModuleMap.values()].filter((mod) => {
        if (!mod.id?.startsWith(CSS)) return false;
        const source = page(keyOf(mod.id, CSS));
        return (
          source !== undefined &&
          (realPath(source.file) === file ||
            realPath(source.layout) === file ||
            file.startsWith(
              path.join(realPath(path.dirname(source.layout)), path.sep),
            ))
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
  return [
    resolveFallback(),
    mdx(),
    pages(page),
    react({ include: /\.(mdx|[jt]sx?)$/ }),
  ];
}
