import type { Command } from "commander";
import { MCP_LOG, openLog } from "../log";
import { startMcp } from "../mcp/mcp";
import { PageServerClient } from "../page-server/client";
import type { ServeOptions } from "../http/server";
import { restartServer, serverInfo } from "./mcp-server";
import {
  pageServerOptions,
  usage,
  withPageServerFlags,
  type Context,
  type ServerFlags,
} from "./options";
import { messageOf } from "../errors";

// `mcp` and `mcp server [restart]`.
export function registerMcp(program: Command, ctx: Context): void {
  const mcp = withPageServerFlags(program.command("mcp"))
    .description(
      "MCP server over stdio; pages are served by one shared page server",
    )
    .option("--app", "show pages in the host's side panel (MCP Apps)")
    .option(
      "--no-app",
      "no side panel; default: show it when the host supports MCP Apps",
    )
    .action(async (flags: ServerFlags & { app?: boolean }) => {
      await serveMcp(pageServerOptions(flags), flags.app, ctx);
    });

  const server = mcp
    .command("server")
    .description(
      "pid, uptime, URL, config, log and connected mcp clients of the running page server",
    )
    .action(async () => {
      for (const line of await serverInfo()) console.log(line);
      ctx.exit(0);
    });
  withPageServerFlags(server.command("restart"))
    .description(
      "stop the page server and start one with the current code; a running one keeps its port and config",
    )
    .action(async (flags: ServerFlags) => {
      try {
        const lines = await restartServer(pageServerOptions(flags));
        for (const line of lines) console.log(line);
      } catch (err) {
        usage(messageOf(err));
      }
      ctx.exit(0);
    });
}

async function serveMcp(
  options: ServeOptions,
  app: boolean | undefined,
  ctx: Context,
): Promise<void> {
  const log = openLog(MCP_LOG, "mcp");
  log.info({ options, app }, "started");
  const pages = new PageServerClient(options, log);
  const sync = startMcp(
    pages,
    ctx.version,
    () => {
      log.info("stdin closed");
      ctx.exit(0);
    },
    log,
    app,
  );
  // Tools that need the page server wait for it, or fail with the reason.
  let url: string;
  try {
    ({ url } = await pages.connect());
  } catch (err) {
    log.error({ err }, "page server unavailable");
    console.error(`n6k-serve: ${messageOf(err)}`);
    return;
  }
  console.error(`n6k-serve pages ${url}`);
  await sync();
}
