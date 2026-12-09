import { defineConfig } from "tsdown";

export default defineConfig({
  entry: ["src/cli.ts"],
  outDir: "dist",
  format: "esm",
  platform: "neutral",
  unbundle: true,
  deps: { neverBundle: true },
});
