import type { Command } from "commander";
import { runPageServer } from "../page-server";
import {
  exitWhenIdle,
  pageServerOptions,
  withPageServerFlags,
  type Context,
  type ServerFlags,
} from "./options";

// `pages`: the .mdx pages in a directory; mcp processes share one of these.
export function registerPages(program: Command, ctx: Context): void {
  withPageServerFlags(program.command("pages"))
    .description(
      "serve the .mdx pages in a directory; mcp processes start and share it",
    )
    .addOption(exitWhenIdle())
    .action(async (flags: ServerFlags & { exitWhenIdle: boolean }) => {
      await runPageServer(
        pageServerOptions(flags),
        ctx.version,
        flags.exitWhenIdle,
      );
      ctx.exit(0);
    });
}
