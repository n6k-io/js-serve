import path from "node:path";
import { Auth, TOKEN_PARAM } from "../auth/auth";
import { existsSync, readFileSync } from "node:fs";
import type { Command } from "commander";
import { parseAttachUrls } from "@n6k.io/build/pipeline";
import { DataArgError, resolveData, type DataSource } from "../data/args";
import { DataCore, sessionData, sourcesConfig } from "../data/core";
import { sourceUrl } from "../http/files-route";
import { LoginTokens } from "../auth/login-tokens";
import { OidcLogins } from "../auth/oidc";
import { BARE_LAYOUT, DEFAULT_LAYOUT, SRC_DIR } from "../paths";
import { stderrLog } from "../log";
import { SavedLogins, scopeOf } from "../auth/saved-logins";
import { AUTH_PREFIX, CALLBACK_PATH } from "../auth/sign-in";
import { nativeOrReason } from "../native";
import {
  startServer,
  type ServeOptions,
  type ServedPage,
  type Site,
} from "../http/server";
import type { DataSources } from "../render/vite-plugin";
import { watchFile } from "../page-server/watch";
import {
  serveOptions,
  usage,
  withDataFlags,
  withServerFlags,
  type DataFlags,
  type ServerFlags,
} from "./options";
import { messageOf } from "../errors";

// `page` and `sql`: one .mdx page, its sources from `attach:` and --data.
export function registerPage(program: Command): void {
  withDataFlags(withServerFlags(program.command("page")))
    .description("serve one .mdx page")
    .argument("<page.mdx>")
    .action(async (arg: string, flags: ServerFlags & DataFlags) => {
      await servePage(arg, flags, serveOptions(flags), DEFAULT_LAYOUT);
    });

  withDataFlags(withServerFlags(program.command("sql")))
    .description("serve the SQL editor")
    .option("--console", "serve the SQL console instead of the editor", false)
    .action(async (flags: ServerFlags & DataFlags & { console: boolean }) => {
      await servePage(
        path.join(SRC_DIR, "sql", flags.console ? "console.mdx" : "editor.mdx"),
        flags,
        serveOptions(flags),
        BARE_LAYOUT,
      );
    });
}

function dataSourcesOf(sources: Record<string, DataSource>): DataSources {
  const entries = Object.entries(sources);
  return {
    data: Object.fromEntries(entries.map(([a, s]) => [a, s.url])),
    tokens: Object.fromEntries(entries.map(([a, s]) => [a, s.token])),
    catalogs: Object.fromEntries(entries.map(([a, s]) => [a, s.catalog])),
  };
}

function printSources(
  data: Record<string, DataSource>,
  dataFlags: string[],
): void {
  const flagged = new Set(Object.keys(resolveData({}, dataFlags)));
  const rows = Object.entries(data).map(([alias, { url, catalog }]) => {
    const tag = flagged.has(alias) ? "--data" : "attach:";
    const name = catalog === alias ? alias : `${alias}:${catalog}`;
    return [`${name}=${url}`, `(${tag})`] as const;
  });
  if (rows.length === 0) return;
  const width = Math.max(...rows.map(([entry]) => entry.length));
  console.error("\ndata:");
  for (const [entry, tag] of rows)
    console.error(`  ${entry.padEnd(width)}  ${tag}`);
}

async function servePage(
  arg: string,
  flags: DataFlags,
  options: ServeOptions,
  layout: string,
): Promise<void> {
  const mdxPath = path.resolve(arg);
  if (!mdxPath.endsWith(".mdx")) usage(`${arg}: not an .mdx file`);
  if (!existsSync(mdxPath)) usage(`${arg}: no such file`);
  const saved = new SavedLogins();
  const logins = new OidcLogins(saved);

  const resolveDataFor = (): Record<string, DataSource> => {
    let urls;
    try {
      urls = parseAttachUrls(readFileSync(mdxPath, "utf8"));
    } catch (err) {
      throw new DataArgError(`${arg}: ${messageOf(err)}`);
    }
    return resolveData(urls, flags.data);
  };

  let data: Record<string, DataSource>;
  try {
    data = resolveDataFor();
  } catch (err) {
    if (err instanceof DataArgError) usage(err.message);
    throw err;
  }
  let sources = dataSourcesOf(data);
  const page: ServedPage = {
    title: path.basename(mdxPath),
    key: "",
    file: mdxPath,
    layout,
    layoutProps: {
      page: path.basename(mdxPath, ".mdx"),
      source: sourceUrl(""),
    },
    dataSources: () => sources,
  };
  const site: Site = {
    resolve: (pathname) => ({ kind: "page", page, rest: pathname }),
    page: (key) => (key === "" ? page : undefined),
    list: () => [""],
  };
  const log = stderrLog("page");
  const tokens = new LoginTokens(saved, log);
  // Only hosts a sign-in link was handed out for: the route takes no token.
  const signInUrls = new Map<string, string>();
  // A token given in --data, else the stored login.
  const tokenFor = (url: string) =>
    Object.values(data).find((s) => s.url === url && s.token !== "")?.token;
  const core = new DataCore(
    () => sourcesConfig(sources),
    nativeOrReason(log),
    log,
    {
      token: async (url) => tokenFor(url) ?? tokens.token(url),
      forget: (url) => tokens.forget(url),
      issuer: (url: string) => logins.status(url).then((s) => s?.issuer),
      stamp: () => saved.stamp(),
      signInLink: async (url) => {
        if (!(await logins.status(url))) return;
        const host = scopeOf(url);
        signInUrls.set(host, url);
        return new URL(AUTH_PREFIX + host, server.url).href;
      },
      logout: async (url) => {
        tokens.forget(url);
        return saved.remove(scopeOf(url));
      },
    },
  );
  const redirectUri = () => new URL(CALLBACK_PATH, server.url).href;
  const auth = Auth.load();
  const server = await startServer(site, {
    ...options,
    auth,
    data: sessionData(core),
    signIn: (url) => logins.status(url),
    logout: () => logins.logout(),
    callback: (params) => logins.callback(params),
    login: async (alias, _page, returnTo) => {
      const source = data[alias];
      if (!source) throw new Error(`no source ${alias}`);
      return logins.start(source.url, redirectUri(), returnTo);
    },
    loginHost: async (host) => {
      const url = signInUrls.get(host);
      if (!url) throw new Error(`no sign-in was asked for ${host}`);
      return logins.start(url, redirectUri());
    },
  });

  console.error(`n6k-serve ${server.url}?${TOKEN_PARAM}=${auth.root}`);
  printSources(data, flags.data);

  watchFile(mdxPath, async () => {
    try {
      const nextData = resolveDataFor();
      const next = dataSourcesOf(nextData);
      data = nextData;
      const dataChanged = JSON.stringify(next) !== JSON.stringify(sources);
      sources = next;
      server.reload("");
      if (dataChanged)
        console.error(`reloaded ${path.basename(mdxPath)}: data changed`);
    } catch (err) {
      console.error(messageOf(err));
    }
  });
}
