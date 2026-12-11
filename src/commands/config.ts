import type { Command } from "commander";
import { configReport } from "../config-report";
import type { Context } from "./options";

export function registerConfig(program: Command, ctx: Context): void {
  program
    .command("config")
    .description("show n6k-serve's config, data, state and cache locations")
    .action(() => {
      for (const line of configReport()) console.log(line);
      ctx.exit(0);
    });
}
