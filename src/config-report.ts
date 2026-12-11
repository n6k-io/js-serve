import path from "node:path";
import { existsSync } from "node:fs";
import { tokenFile } from "./auth/auth";
import { MCP_LOG, SERVER_LOG } from "./log";
import { LOCK } from "./page-server/lock";
import {
  cacheDir,
  configDir,
  dataDir,
  mcpConfigFile,
  mcpPagesDir,
  mcpStateDir,
  secretDir,
  stateDir,
} from "./paths";

type Env = Record<string, string | undefined>;
type Entry = { label: string; file: string; dir?: boolean };
type Base = { label: string; xdg: string; dir: string; entries: Entry[] };

function bases(env: Env): Base[] {
  const state = (file: string) =>
    path.join(mcpStateDir(env), path.basename(file));
  return [
    {
      label: "config",
      xdg: "XDG_CONFIG_HOME",
      dir: configDir(env),
      entries: [
        { label: "token", file: tokenFile(env) },
        { label: "servers", file: mcpConfigFile(env) },
      ],
    },
    {
      label: "data",
      xdg: "XDG_DATA_HOME",
      dir: dataDir(env),
      entries: [{ label: "pages", file: mcpPagesDir(env), dir: true }],
    },
    {
      label: "state",
      xdg: "XDG_STATE_HOME",
      dir: stateDir(env),
      entries: [
        { label: "lock", file: state(LOCK) },
        { label: "server log", file: state(SERVER_LOG) },
        { label: "mcp log", file: state(MCP_LOG) },
      ],
    },
    {
      label: "cache",
      xdg: "XDG_CACHE_HOME",
      dir: cacheDir(env),
      entries: [
        {
          label: "extensions",
          file: path.join(cacheDir(env), "duckdb"),
          dir: true,
        },
      ],
    },
  ];
}

export function configReport(env: Env = process.env): string[] {
  const all = bases(env);
  const rows: Entry[] = [
    ...all.flatMap((b) => b.entries),
    { label: "duckdb secrets", file: secretDir(env), dir: true },
  ];
  const shown = (e: Entry) => (e.dir ? e.file + path.sep : e.file);
  const labelWidth = Math.max(...rows.map((e) => e.label.length));
  const fileWidth = Math.max(...rows.map((e) => shown(e).length));
  const row = (e: Entry, indent: string) =>
    `${indent}${e.label.padEnd(labelWidth)}  ${shown(e).padEnd(fileWidth)}  ${existsSync(e.file) ? "present" : "missing"}`;

  const lines: string[] = [];
  for (const b of all) {
    const set = env[b.xdg];
    const source =
      set && path.isAbsolute(set) ? `${b.xdg}=${set}` : `$${b.xdg} unset`;
    lines.push(`${b.label.padEnd(6)}  ${b.dir}  (${source})`);
    for (const e of b.entries) lines.push(row(e, "  "));
  }
  lines.push(`${row(rows.at(-1)!, "")}  (shared with n6kd)`);
  return lines;
}
