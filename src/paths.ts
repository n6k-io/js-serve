import os from "node:os";
import path from "node:path";
import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const SERVE_ROOT = path.dirname(
  path.dirname(fileURLToPath(import.meta.url)),
);
export const SRC_DIR = path.join(SERVE_ROOT, "src");
export const RENDER_DIR = path.join(SRC_DIR, "render");
export const SSR_DIST = path.join(SERVE_ROOT, "dist", "ssr");
export const CLIENT_DIST = path.join(SERVE_ROOT, "dist", "client");
export const PANEL_LOADER = path.join(SERVE_ROOT, "dist", "panel", "loader.js");
export const PANEL_DEV_HOST = path.join(
  SERVE_ROOT,
  "dist",
  "panel",
  "dev-host.js",
);

function nodeModulesChain(fromDir: string): string[] {
  const dirs: string[] = [];
  let dir = fromDir;
  for (;;) {
    const candidate = path.join(dir, "node_modules");
    if (existsSync(candidate)) dirs.push(candidate);
    const parent = path.dirname(dir);
    if (parent === dir) return dirs;
    dir = parent;
  }
}

export const SERVE_NODE_MODULES = nodeModulesChain(SERVE_ROOT);

type Env = Record<string, string | undefined>;

// XDG on every OS, macOS included; the spec ignores relative values.
function xdgBase(name: string, fallback: string, env: Env): string {
  const dir = env[name];
  if (dir && path.isAbsolute(dir)) return dir;
  return path.join(env.HOME ?? os.homedir(), fallback);
}

export const configDir = (env: Env = process.env) =>
  path.join(xdgBase("XDG_CONFIG_HOME", ".config", env), "n6k");
export const dataDir = (env: Env = process.env) =>
  path.join(xdgBase("XDG_DATA_HOME", path.join(".local", "share"), env), "n6k");
export const stateDir = (env: Env = process.env) =>
  path.join(
    xdgBase("XDG_STATE_HOME", path.join(".local", "state"), env),
    "n6k",
  );
export const cacheDir = (env: Env = process.env) =>
  path.join(xdgBase("XDG_CACHE_HOME", ".cache", env), "n6k");

export const mcpConfigFile = (env: Env = process.env) =>
  path.join(configDir(env), "mcp", "servers.yaml");
export const mcpStateDir = (env: Env = process.env) =>
  path.join(stateDir(env), "mcp");
export const mcpPagesDir = (env: Env = process.env) =>
  path.join(dataDir(env), "mcp", "pages");

export function privateDir(dir: string): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  return dir;
}

// DuckDB's default secret_directory, where `n6kd auth login` stores its logins; not XDG, so both share it.
export const secretDir = (env: Env = process.env) =>
  path.join(env.HOME ?? os.homedir(), ".duckdb", "stored_secrets");

export const STATE_DIR = mcpStateDir();
export const EXTENSION_DIR = path.join(cacheDir(), "duckdb");

export const DEFAULT_LAYOUT = path.join(RENDER_DIR, "layouts", "default.tsx");
export const BARE_LAYOUT = path.join(RENDER_DIR, "layouts", "bare.tsx");
