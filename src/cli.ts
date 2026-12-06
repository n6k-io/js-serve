#!/usr/bin/env bun
import path from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { Command } from "commander";
import { parseAttachUrls } from "@n6k.io/build/pipeline";
import { DataArgError, resolveData, type DataSource } from "./data-args";
import { hasWasmExtensions } from "./assets";
import { parsePages, type PagesConfig } from "./pages";
import { PagesSite } from "./pages-site";
import { SECRET_PARAM } from "./secret";
import {
  reloadPage,
  startServer,
  type ServeOptions,
  type ServedPage,
  type Site,
} from "./server";
import { sourceUrl } from "./files-route";
import { watchFile } from "./watch";
import { startMcp } from "./mcp";
import { runPageServer } from "./page-server";
import { PageServerClient, type PageServerOptions } from "./page-server-client";
import { OidcError, OidcLogins, type OidcSession } from "./oidc";
import { LogoutError, logout } from "./logout";
import { BARE_LAYOUT, DEFAULT_LAYOUT, SRC_DIR } from "./paths";
import type { RootProps } from "./vite-plugin";
import pkg from "../package.json";

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const collect = (value: string, acc: string[]): string[] => [...acc, value];

type ServerFlags = {
  port: string;
  host: string;
  origin: string[];
  ssr: boolean;
};
type DataFlags = { data: string[]; oidcLogin: boolean };

function withServerFlags(cmd: Command): Command {
  return cmd
    .option("--port <port>", "port to listen on", "3000")
    .option("--host <host>", "host to bind", "127.0.0.1")
    .option("--origin <origin>", "allowed origin (repeatable)", collect, [])
    .option("--no-ssr", "serve pages without server rendering");
}

// `--port` and `--host` apply only when this process starts the shared page server.
function withPageServerFlags(cmd: Command): Command {
  return cmd
    .option("--port <port>", "port for the page server", "54761")
    .option("--host <host>", "host for the page server", "127.0.0.1")
    .option("--no-ssr", "serve pages without server rendering")
    .option("--oidc-login", "sign in to data sources with OIDC", false);
}

function withDataFlags(cmd: Command): Command {
  return cmd
    .option(
      "--data <[alias[:catalog]=]n6k://…>",
      "data source (repeatable)",
      collect,
      [],
    )
    .option("--oidc-login", "sign in to data sources with OIDC", false);
}

function serveOptions(flags: ServerFlags): ServeOptions {
  const port = Number(flags.port);
  if (!Number.isInteger(port) || port < 0)
    fail(`--port ${flags.port}: not a port`);
  if (!hasWasmExtensions())
    fail("n6k duckdb wasm extensions missing from @n6k.io/db");
  return {
    hostname: flags.host,
    port,
    origins: flags.origin,
    ssr: flags.ssr,
  };
}

const program = new Command("n6k-serve")
  .description(pkg.description)
  .version(pkg.version);

withDataFlags(withServerFlags(program.command("page")))
  .description("serve one .mdx page")
  .argument("<page.mdx>")
  .option("--layout <module>", "layout component, imported like a JS import")
  .action(
    async (
      arg: string,
      flags: ServerFlags & DataFlags & { layout?: string },
    ) => {
      let layout = DEFAULT_LAYOUT;
      if (flags.layout !== undefined) {
        try {
          layout = Bun.resolveSync(flags.layout, process.cwd());
        } catch (err) {
          fail(
            `--layout ${flags.layout}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
      await servePage(arg, flags, serveOptions(flags), layout);
    },
  );

withServerFlags(program.command("site"))
  .description("serve the pages listed in a pages.yml")
  .argument("<pages.yml>")
  .action(async (arg: string, flags: ServerFlags) => {
    await servePages(arg, serveOptions(flags));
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

withPageServerFlags(program.command("mcp"))
  .description(
    "MCP server over stdio; pages are served by one shared page server",
  )
  .action(async ({ oidcLogin, ...flags }: ServerFlags & DataFlags) => {
    await serveMcp({ ...serveOptions({ ...flags, origin: [] }), oidcLogin });
  });

withPageServerFlags(program.command("page-server", { hidden: true }))
  .description("the shared page server that mcp processes start and use")
  .action(async (flags: ServerFlags & { oidcLogin: boolean }) => {
    await runPageServer(
      serveOptions({ ...flags, origin: [] }),
      pkg.version,
      flags.oidcLogin,
    );
    process.exit(0);
  });

program
  .command("logout")
  .description("list saved sign-ins, or sign out")
  .argument("[url]", "n6k://host[:port]")
  .option("--all", "sign out of all", false)
  .action(async (url: string | undefined, flags: { all: boolean }) => {
    if (url !== undefined && flags.all)
      fail("logout: give a URL or --all, not both");
    try {
      for (const out of await logout(url, flags.all)) console.error(out);
    } catch (err) {
      if (err instanceof LogoutError) fail(err.message);
      throw err;
    }
    process.exit(0);
  });

await program.parseAsync();

async function servePage(
  arg: string,
  flags: DataFlags,
  options: ServeOptions,
  layout: string,
): Promise<void> {
  const mdxPath = path.resolve(arg);
  if (!mdxPath.endsWith(".mdx")) fail(`${arg}: not an .mdx file`);
  if (!existsSync(mdxPath)) fail(`${arg}: no such file`);
  const dataFlags = flags.data;
  const logins = flags.oidcLogin ? new OidcLogins() : undefined;

  const login = async (
    sources: Record<string, DataSource>,
  ): Promise<Map<string, OidcSession>> => {
    const out = new Map<string, OidcSession>();
    if (!logins) return out;
    for (const [alias, { url, token }] of Object.entries(sources)) {
      if (token === "") out.set(alias, await logins.sessionFor(url));
    }
    return out;
  };

  const attachUrls = () => {
    try {
      return parseAttachUrls(readFileSync(mdxPath, "utf8"));
    } catch (err) {
      throw new DataArgError(
        `${arg}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };
  const resolveDataFor = (): Record<string, DataSource> =>
    resolveData(attachUrls(), dataFlags);

  const propsFor = (
    sources: Record<string, DataSource>,
    oidc: string[],
  ): RootProps => {
    const entries = Object.entries(sources);
    return {
      data: Object.fromEntries(entries.map(([a, s]) => [a, s.url])),
      tokens: Object.fromEntries(entries.map(([a, s]) => [a, s.token])),
      catalogs: Object.fromEntries(entries.map(([a, s]) => [a, s.catalog])),
      oidc,
    };
  };

  let data: Record<string, DataSource>;
  let sessions: Map<string, OidcSession>;
  try {
    data = resolveDataFor();
    sessions = await login(data);
  } catch (err) {
    if (err instanceof DataArgError || err instanceof OidcError)
      fail(err.message);
    throw err;
  }
  let rootProps = propsFor(data, [...sessions.keys()]);
  const page: ServedPage = {
    title: path.basename(mdxPath),
    key: "",
    file: mdxPath,
    layout,
    layoutProps: {
      page: path.basename(mdxPath, ".mdx"),
      source: sourceUrl(""),
    },
    rootProps: () => rootProps,
  };
  const site: Site = {
    resolve: (pathname) => ({ kind: "page", page, rest: pathname }),
    page: (key) => (key === "" ? page : undefined),
  };
  const secret = logins
    ? Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
        "base64url",
      )
    : undefined;
  const server = await startServer(site, {
    ...options,
    token: (alias) => sessions.get(alias)?.token(),
    secret,
  });

  const url = new URL(server.url);
  if (secret) url.searchParams.set(SECRET_PARAM, secret);
  console.error(`n6k-serve ${url}`);
  const flagged = new Set(Object.keys(resolveData({}, dataFlags)));
  const rows = Object.entries(data).map(([alias, { url, catalog }]) => {
    const tags = [flagged.has(alias) ? "--data" : "attach:"];
    if (sessions.has(alias)) tags.push("oidc");
    const name = catalog === alias ? alias : `${alias}:${catalog}`;
    return [`${name}=${url}`, `(${tags.join(", ")})`];
  });
  if (rows.length > 0) {
    const width = Math.max(...rows.map(([entry]) => entry!.length));
    console.error("\ndata:");
    for (const [entry, tags] of rows)
      console.error(`  ${entry!.padEnd(width)}  ${tags}`);
  }

  watchFile(mdxPath, async () => {
    try {
      const nextData = resolveDataFor();
      const nextSessions = await login(nextData);
      const next = propsFor(nextData, [...nextSessions.keys()]);
      data = nextData;
      sessions = nextSessions;
      if (JSON.stringify(next) === JSON.stringify(rootProps)) return;
      rootProps = next;
      reloadPage(server, "");
      console.error(`reloaded ${path.basename(mdxPath)}: data changed`);
    } catch (err) {
      console.error(err instanceof Error ? err.message : String(err));
    }
  });
}

async function servePages(arg: string, options: ServeOptions): Promise<void> {
  const file = path.resolve(arg);
  const load = (): PagesConfig => parsePages(readFileSync(file, "utf8"), file);

  let config: PagesConfig;
  try {
    config = load();
  } catch (err) {
    if (err instanceof Error) fail(err.message);
    throw err;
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
      console.error(err instanceof Error ? err.message : String(err));
    }
  });
}

async function serveMcp(options: PageServerOptions): Promise<void> {
  const pages = new PageServerClient(options);
  try {
    await pages.connect();
  } catch (err) {
    fail(err instanceof Error ? err.message : String(err));
  }
  console.error(`n6k-serve pages ${await pages.baseUrl()}`);
  startMcp(pages, pkg.version, () => process.exit(0));
}
