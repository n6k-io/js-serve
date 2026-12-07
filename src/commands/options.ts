import path from "node:path";
import type { Command } from "commander";
import type { ServeOptions } from "../server";

// Thrown for bad input; cli.ts prints the message and exits 1.
export class UsageError extends Error {}

export function usage(message: string): never {
  throw new UsageError(message);
}

export const messageOf = (err: unknown) =>
  err instanceof Error ? err.message : String(err);

// What a command needs from the entry point.
export type Context = {
  version: string;
  // For commands that finish once their output is written.
  exit: (code?: number) => never;
};

export type ServerFlags = {
  port: string;
  host: string;
  origin: string[];
  ssr: boolean;
  config?: string;
};
export type DataFlags = { data: string[] };

export const PAGE_SERVER: ServeOptions = {
  hostname: "127.0.0.1",
  port: 54_761,
  origins: [],
};

const collect = (value: string, acc: string[]): string[] => [...acc, value];

export function withServerFlags(cmd: Command): Command {
  return cmd
    .option("--port <port>", "port to listen on", "3000")
    .option("--host <host>", "host to bind", "127.0.0.1")
    .option("--origin <origin>", "allowed origin (repeatable)", collect, [])
    .option("--no-ssr", "serve pages without server rendering");
}

// `--port` and `--host` apply only when this process starts the shared page server.
export function withPageServerFlags(cmd: Command): Command {
  return cmd
    .option(
      "--port <port>",
      "port for the page server",
      String(PAGE_SERVER.port),
    )
    .option("--host <host>", "host for the page server", PAGE_SERVER.hostname)
    .option("--no-ssr", "serve pages without server rendering")
    .option(
      "--config <file>",
      "data servers and aliases (default: $XDG_CONFIG_HOME/n6k/mcp/servers.yaml)",
    );
}

export function withDataFlags(cmd: Command): Command {
  return cmd.option(
    "--data <[alias[:catalog]=]n6k://…>",
    "data source (repeatable)",
    collect,
    [],
  );
}

export function serveOptions(flags: ServerFlags): ServeOptions {
  const port = Number(flags.port);
  if (!Number.isInteger(port) || port < 0)
    usage(`--port ${flags.port}: not a port`);
  return {
    hostname: flags.host,
    port,
    origins: flags.origin,
    ssr: flags.ssr,
    ...(flags.config !== undefined && { config: path.resolve(flags.config) }),
  };
}

export const pageServerOptions = (flags: ServerFlags): ServeOptions =>
  serveOptions({ ...flags, origin: [] });
