import path from "node:path";
import { build } from "vite";
import react from "@vitejs/plugin-react";
import { SERVE_ROOT, SRC_DIR, SSR_DIST } from "../src/paths";
import { N6K_RESOLVE } from "../src/vite-plugin";

// Input names are source paths without extension: builtModules finds them that way.
const SSR_ENTRIES = [
  "root.tsx",
  "page-view.tsx",
  "layouts/default.tsx",
  "layouts/bare.tsx",
];

await build({
  root: SERVE_ROOT,
  configFile: false,
  envDir: false,
  publicDir: false,
  logLevel: "warn",
  mode: "production",
  plugins: [react()],
  resolve: N6K_RESOLVE,
  build: {
    ssr: true,
    outDir: SSR_DIST,
    emptyOutDir: true,
    rolldownOptions: {
      input: Object.fromEntries(
        SSR_ENTRIES.map((file) => [
          file.replace(/\.tsx$/, ""),
          path.join(SRC_DIR, file),
        ]),
      ),
      output: { format: "es", entryFileNames: "[name].js" },
    },
  },
});
