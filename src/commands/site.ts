import path from "node:path";
import { readFileSync } from "node:fs";
import type { Command } from "commander";
import { parsePages, type PagesConfig } from "../pages";
import { PagesSite } from "../pages-site";
import { reloadPage, startServer, type ServeOptions } from "../server";
import { watchFile } from "../watch";
import {
  messageOf,
  serveOptions,
  usage,
  withServerFlags,
  type ServerFlags,
} from "./options";

// `site`: the pages a pages.yml lists, reloaded when it changes.
export function registerSite(program: Command): void {
  withServerFlags(program.command("site"))
    .description("serve the pages listed in a pages.yml")
    .argument("<pages.yml>")
    .action(async (arg: string, flags: ServerFlags) => {
      await servePages(arg, serveOptions(flags));
    });
}

async function servePages(arg: string, options: ServeOptions): Promise<void> {
  const file = path.resolve(arg);
  const load = (): PagesConfig => parsePages(readFileSync(file, "utf8"), file);

  let config: PagesConfig;
  try {
    config = load();
  } catch (err) {
    usage(messageOf(err));
  }

  const site = new PagesSite((key) => reloadPage(server, key));
  site.update(config);
  const server = await startServer(site, options);
  console.error(`n6k-serve ${server.url}`);

  watchFile(file, () => {
    try {
      site.update(load());
      console.error(`reloaded ${path.basename(file)}`);
    } catch (err) {
      console.error(messageOf(err));
    }
  });
}
