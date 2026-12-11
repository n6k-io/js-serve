import type { Command } from "commander";
import { systemCheck } from "../system-check";
import type { Context } from "./options";

export function registerSystemCheck(program: Command, ctx: Context): void {
  program
    .command("system-check")
    .description("check this machine can run n6k-serve")
    .action(async () => {
      const { ok, lines } = await systemCheck();
      for (const line of lines) console.log(line);
      ctx.exit(ok ? 0 : 1);
    });
}
