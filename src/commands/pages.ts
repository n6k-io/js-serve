import { Option, type Command } from "commander";
import { SERVER_LOG } from "../log";
import { LOCK } from "../page-lock";
import { runPageServer, type PagesOptions } from "../page-server";
import { mcpConfigFile, mcpPagesDir } from "../paths";
import {
  collect,
  serveOptions,
  usage,
  type Context,
  type ServerFlags,
} from "./options";

type PagesFlags = Omit<ServerFlags, "port"> & {
  port?: string;
  log?: string;
  lock?: string;
  control?: boolean;
  viewKey?: boolean;
  exitWhenIdle?: boolean;
  mcp?: boolean;
};

const PORT = 5476;
const MCP_PORT = 54_761;

// --mcp: the server mcp processes spawn and share.
function pagesOptions(flags: PagesFlags): PagesOptions {
  const mcp = flags.mcp === true;
  const control = flags.control ?? mcp;
  const exitWhenIdle = flags.exitWhenIdle ?? mcp;
  const lock = flags.lock ?? (mcp ? LOCK : undefined);
  if (exitWhenIdle && !control) usage("--exit-when-idle needs --control");
  if (lock !== undefined && !control) usage("--lock needs --control");
  return {
    ...serveOptions({
      ...flags,
      port: flags.port ?? String(mcp ? MCP_PORT : PORT),
      origin: flags.origin.length > 0 ? flags.origin : mcp ? ["*"] : [],
      pagesDir: flags.pagesDir ?? (mcp ? mcpPagesDir() : "pages"),
      config: flags.config ?? (mcp ? mcpConfigFile() : undefined),
    }),
    logFile: flags.log ?? (mcp ? SERVER_LOG : undefined),
    lock,
    serveControl: control,
    withViewKey: flags.viewKey ?? mcp,
    exitWhenIdle,
  };
}

export function registerPages(program: Command, ctx: Context): void {
  program
    .command("pages")
    .description("serve the .mdx pages in a directory")
    .option("--port <port>", `port to listen on (default: ${PORT})`)
    .option("--host <host>", "host to bind", "127.0.0.1")
    .option("--origin <origin>", "allowed origin (repeatable)", collect, [])
    .option("--no-ssr", "serve pages without server rendering")
    .option("--pages-dir <dir>", "directory of .mdx pages (default: ./pages)")
    .option("--config <file>", "data servers and aliases (default: none)")
    .option(
      "--layout <module>",
      "layout component for every page, imported like a JS import",
    )
    .option("--log <file>", "append JSON log lines here (default: stderr)")
    .option(
      "--lock <file>",
      "write this lock file, where mcp processes find the server; needs --control",
    )
    .option("--control", "serve the control API mcp processes use")
    .option("--view-key", "let the MCP panel read the data routes")
    .option(
      "--exit-when-idle",
      "exit once no mcp process has held a control connection for 30s; needs --control",
    )
    .addOption(
      new Option(
        "--mcp",
        "every MCP default: --lock, --control, --view-key, --exit-when-idle, --origin '*', MCP's pages dir, config and log, port 54761",
      ).hideHelp(),
    )
    .action(async (flags: PagesFlags) => {
      await runPageServer(pagesOptions(flags), ctx.version);
      ctx.exit(0);
    });
}
