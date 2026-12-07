import type { Command } from "commander";
import { MCP_LOG, openLog } from "../log";
import { startMcp } from "../mcp";
import { runPageServer } from "../page-server";
import { PageServerClient } from "../page-server-client";
import type { ServeOptions } from "../server";
import { restartServer, serverInfo } from "./mcp-server";
import {
  messageOf,
  pageServerOptions,
  usage,
  withPageServerFlags,
  type Context,
  type ServerFlags,
} from "./options";

// `mcp`, `mcp server info|restart`, and the hidden `page-server` that mcp processes share.
export function registerMcp(program: Command, ctx: Context): void {
  const mcp = withPageServerFlags(program.command("mcp"))
    .description(
      "MCP server over stdio; pages are served by one shared page server",
    )
    .action(async (flags: ServerFlags) => {
      await serveMcp(pageServerOptions(flags), ctx);
    });

  const server = mcp.command("server").description("the shared page server");
  server
    .command("info")
    .description("pid, uptime, URL, config and log of the running page server")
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

  withPageServerFlags(program.command("page-server", { hidden: true }))
    .description("the shared page server that mcp processes start and use")
    .action(async (flags: ServerFlags) => {
      await runPageServer(pageServerOptions(flags), ctx.version);
      ctx.exit(0);
    });
}

async function serveMcp(options: ServeOptions, ctx: Context): Promise<void> {
  const log = openLog(MCP_LOG, "mcp");
  log.info({ options }, "started");
  const pages = new PageServerClient(options, log);
  try {
    await pages.connect();
  } catch (err) {
    usage(messageOf(err));
  }
  console.error(`n6k-serve pages ${await pages.baseUrl()}`);
  startMcp(
    pages,
    ctx.version,
    () => {
      log.info("stdin closed");
      ctx.exit(0);
    },
    log,
  );
}
