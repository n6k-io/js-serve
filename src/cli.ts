#!/usr/bin/env node
import { Command } from "commander";
import { registerConfig } from "./commands/config";
import { registerLogout } from "./commands/logout";
import { registerMcp } from "./commands/mcp";
import { UsageError, type Context } from "./commands/options";
import { registerPage } from "./commands/page";
import { registerPages } from "./commands/pages";
import { registerSystemCheck } from "./commands/system-check";
import pkg from "../package.json";

const ctx: Context = {
  version: pkg.version,
  exit: (code = 0) => process.exit(code),
};

const program = new Command("n6k-serve")
  .description(pkg.description)
  .version(pkg.version);

registerPage(program, ctx);
registerPages(program, ctx);
registerMcp(program, ctx);
registerLogout(program, ctx);
registerSystemCheck(program, ctx);
registerConfig(program, ctx);

try {
  await program.parseAsync();
} catch (err) {
  if (!(err instanceof UsageError)) throw err;
  console.error(err.message);
  process.exit(1);
}
