import path from "node:path";
import { build, type InlineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { bundleN6kDuckDB, n6kWasmExtensions } from "@n6k.io/build/vite";
import {
  CLIENT_DIST,
  PANEL_DEV_HOST,
  PANEL_LOADER,
  SERVE_ROOT,
  RENDER_DIR,
  SRC_DIR,
  SSR_DIST,
} from "../src/paths";
import { N6K_RESOLVE } from "../src/render/vite-plugin";
import { sharedReact } from "../src/render/shared-react-plugin";
import { CLIENT_PREFIX } from "../src/http/client-route";

// Input names are source paths without extension: builtModules finds them that way.
const SSR_ENTRIES = [
  "root.tsx",
  "page-view.tsx",
  "layouts/default.tsx",
  "layouts/bare.tsx",
];

const CLIENT_ENTRIES = [
  "client/default.ts",
  "client/bare.ts",
  "client/react.ts",
  "client/dev-chooser.tsx",
  "globals.css",
  "html/default.html",
  "html/bare.html",
  "html/doc.html",
  "html/chooser.html",
];

const inputs = (files: string[]) =>
  Object.fromEntries(
    files.map((file) => [
      file.replace(/\.(tsx?|css|html)$/, ""),
      path.join(RENDER_DIR, file),
    ]),
  );

const shared: InlineConfig = {
  root: SERVE_ROOT,
  configFile: false,
  envDir: false,
  publicDir: false,
  logLevel: "warn",
  mode: "production",
  plugins: [react(), tailwindcss(), bundleN6kDuckDB(), n6kWasmExtensions()],
  resolve: N6K_RESOLVE,
};

await build({
  ...shared,
  build: {
    ssr: true,
    outDir: SSR_DIST,
    emptyOutDir: true,
    rolldownOptions: {
      input: inputs(SSR_ENTRIES),
      output: { format: "es", entryFileNames: "[name].js" },
    },
  },
});

// Relative base: the MCP panel imports the client from another origin, so chunks resolve against the client's own URL.
await build({
  ...shared,
  plugins: [
    sharedReact(),
    react(),
    tailwindcss(),
    bundleN6kDuckDB(),
    n6kWasmExtensions(),
  ],
  base: "./",
  // HTML is served from page paths, not from its own place under CLIENT_PREFIX.
  experimental: {
    renderBuiltUrl: (file, { hostType }) =>
      hostType === "html" ? CLIENT_PREFIX + file : { relative: true },
  },
  build: {
    outDir: CLIENT_DIST,
    emptyOutDir: true,
    manifest: "manifest.json",
    rolldownOptions: {
      input: inputs(CLIENT_ENTRIES),
      preserveEntrySignatures: "exports-only",
      // The panel brings its own React: keep the real one out of chunks the page client shares.
      output: {
        codeSplitting: {
          groups: [
            {
              name: "react",
              test: /[/\\]node_modules[/\\](react|react-dom|scheduler)[/\\]|[/\\]react-global\.ts$/,
            },
          ],
        },
      },
    },
  },
});

// Inlined into the panel HTML, so one file.
await build({
  ...shared,
  build: {
    outDir: path.dirname(PANEL_LOADER),
    emptyOutDir: true,
    minify: true,
    modulePreload: false,
    rolldownOptions: {
      input: path.join(SRC_DIR, "mcp", "app", "loader.ts"),
      output: {
        format: "es",
        codeSplitting: false,
        entryFileNames: path.basename(PANEL_LOADER),
      },
    },
  },
});

// /dev/panel's host page, inlined like the loader.
await build({
  ...shared,
  build: {
    outDir: path.dirname(PANEL_DEV_HOST),
    emptyOutDir: false,
    minify: true,
    modulePreload: false,
    rolldownOptions: {
      input: path.join(SRC_DIR, "mcp", "app", "dev-host.ts"),
      output: {
        format: "es",
        codeSplitting: false,
        entryFileNames: path.basename(PANEL_DEV_HOST),
      },
    },
  },
});
