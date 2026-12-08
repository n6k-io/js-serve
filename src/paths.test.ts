import { expect, test } from "bun:test";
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

test.each([
  [configDir, "XDG_CONFIG_HOME", "/home/u/.config/n6k"],
  [dataDir, "XDG_DATA_HOME", "/home/u/.local/share/n6k"],
  [stateDir, "XDG_STATE_HOME", "/home/u/.local/state/n6k"],
  [cacheDir, "XDG_CACHE_HOME", "/home/u/.cache/n6k"],
] as const)("%p follows %s", (dir, name, fallback) => {
  expect(dir({ HOME })).toBe(fallback);
  expect(dir({ HOME, [name]: "/x" })).toBe("/x/n6k");
  expect(dir({ HOME, [name]: "" })).toBe(fallback);
  expect(dir({ HOME, [name]: "rel" })).toBe(fallback);
});

test("mcp locations", () => {
  expect(mcpConfigFile({ HOME })).toBe("/home/u/.config/n6k/mcp/servers.yaml");
  expect(mcpPagesDir({ HOME })).toBe("/home/u/.local/share/n6k/mcp/pages");
  expect(mcpStateDir({ HOME })).toBe("/home/u/.local/state/n6k/mcp");
});
