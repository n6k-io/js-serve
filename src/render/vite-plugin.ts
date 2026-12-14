import { bundleN6kDuckDB, n6kWasmExtensions } from "@n6k.io/build/vite";
import path from "node:path";
import type { Plugin, PluginOption } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { MDX_PAGE } from "@n6k.io/build/pipeline";
import { invalidateCss } from "./css";
import { RENDER_DIR, SERVE_ROOT } from "../paths";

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

// Pages live outside SERVE_ROOT and may lack their own node_modules; bare
// imports retry from RENDER_DIR.
function resolveFallback(): Plugin {
  const fromServe = path.join(RENDER_DIR, "root.tsx");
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

// cssChanged gets each changed file after its CSS is invalidated.
function pageCssUpdates(cssChanged: (file: string) => void): Plugin {
  return {
    name: "n6k-page-css",
    hotUpdate({ file }) {
      if (this.environment.name !== "client") return;
      invalidateCss(file);
      cssChanged(file);
    },
  };
}

export const N6K_RESOLVE = { dedupe: ["react", "react-dom"] };

// A dependency first seen after startup makes Vite reload every open page; the MCP panel's
// host-written document comes back empty from a reload. `include` lists what the scan misses.
export const N6K_OPTIMIZE_DEPS = {
  entries: [
    path.join(RENDER_DIR, "root.tsx"),
    path.join(RENDER_DIR, "mdx-components.tsx"),
    path.join(RENDER_DIR, "page-client.tsx"),
    path.join(RENDER_DIR, "client", "*.{ts,tsx}"),
    MDX_PAGE,
  ],
  include: [
    "react",
    "react-dom/client",
    "react/jsx-dev-runtime",
    "shiki/core",
    "shiki/engine/javascript",
    "shiki/langs/mdx.mjs",
    "shiki/langs/tsx.mjs",
    "shiki/langs/python.mjs",
    "shiki/themes/github-light.mjs",
    "@tanstack/react-query",
    "lucide-react",
  ],
};

export function n6kServePlugins(
  cssChanged: (file: string) => void,
): PluginOption[] {
  return [
    resolveFallback(),
    pageCssUpdates(cssChanged),
    react(),
    tailwindcss(),
    bundleN6kDuckDB(),
    n6kWasmExtensions(),
  ];
}
