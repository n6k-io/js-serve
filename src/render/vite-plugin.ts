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

const ENTRY = "\0n6k-entry:";

export function entryUrl(key: string): string {
  return `/@id/${(ENTRY + encodeURIComponent(key)).replace("\0", "__x00__")}`;
}

// Carries no page content: the page itself is gated data (PAGE_PREFIX) and
// this module is served to anyone.
function entryModule(page: PageSource): string {
  return `import Layout from ${JSON.stringify(page.layout)};
import { mount } from ${JSON.stringify(path.join(RENDER_DIR, "page-client.tsx"))};
void mount(${JSON.stringify(page.key)}, Layout);
`;
}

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
function pages(
  page: (key: string) => PageSource | undefined,
  cssChanged: (file: string) => void,
): Plugin {
  return {
    name: "n6k-pages",
    resolveId(source) {
      if (source.startsWith(ENTRY)) return source;
    },
    load(id) {
      if (!id.startsWith(ENTRY)) return;
      const key = decodeURIComponent(id.slice(ENTRY.length));
      const found = page(key);
      if (!found) throw new Error(`no page ${JSON.stringify(key)}`);
      return entryModule(found);
    },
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
    "shiki",
    "@tanstack/react-query",
    "lucide-react",
  ],
};

export function n6kServePlugins(
  page: (key: string) => PageSource | undefined,
  cssChanged: (file: string) => void,
): PluginOption[] {
  return [resolveFallback(), pages(page, cssChanged), react(), tailwindcss()];
}
