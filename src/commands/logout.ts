import type { Command } from "commander";
import { LogoutError, logout } from "../auth/logout";
import { usage, type Context } from "./options";

export function registerLogout(program: Command, ctx: Context): void {
  program
    .command("logout")
    .description("list saved sign-ins, or sign out")
    .argument("[url]", "n6k://host[:port]")
    .option("--all", "sign out of all", false)
    .action(async (url: string | undefined, flags: { all: boolean }) => {
      if (url !== undefined && flags.all)
        usage("logout: give a URL or --all, not both");
      try {
        for (const out of await logout(url, flags.all)) console.error(out);
      } catch (err) {
        if (err instanceof LogoutError) usage(err.message);
        throw err;
      }
      ctx.exit(0);
    });
}
