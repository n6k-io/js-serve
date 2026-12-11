import { expect, test } from "bun:test";
import path from "node:path";
import {
  cacheDir,
  configDir,
  dataDir,
  mcpConfigFile,
  mcpPagesDir,
  mcpStateDir,
  stateDir,
} from "./paths";

const HOME = "/home/u";
const p = (...parts: string[]) => path.join(HOME, ...parts);

test.each([
  [configDir, "XDG_CONFIG_HOME", p(".config", "n6k")],
  [dataDir, "XDG_DATA_HOME", p(".local", "share", "n6k")],
  [stateDir, "XDG_STATE_HOME", p(".local", "state", "n6k")],
  [cacheDir, "XDG_CACHE_HOME", p(".cache", "n6k")],
] as const)("%p follows %s", (dir, name, fallback) => {
  expect(dir({ HOME })).toBe(fallback);
  expect(dir({ HOME, [name]: "/x" })).toBe(path.join("/x", "n6k"));
  expect(dir({ HOME, [name]: "" })).toBe(fallback);
  expect(dir({ HOME, [name]: "rel" })).toBe(fallback);
});

test("mcp locations", () => {
  expect(mcpConfigFile({ HOME })).toBe(
    p(".config", "n6k", "mcp", "servers.yaml"),
  );
  expect(mcpPagesDir({ HOME })).toBe(
    p(".local", "share", "n6k", "mcp", "pages"),
  );
  expect(mcpStateDir({ HOME })).toBe(p(".local", "state", "n6k", "mcp"));
});
