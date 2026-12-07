import path from "node:path";
import { spawn } from "node:child_process";
import { mkdirSync, openSync, rmSync, writeFileSync } from "node:fs";
import {
  CONTROL_PREFIX,
  LOCK,
  LOG,
  alive,
  readLock,
  type LockInfo,
} from "./page-lock";
import { PagesError } from "./pages";
import type { WireListing } from "./mcp-remote";
import type {
  CallToolResult,
  GetPromptResult,
  ReadResourceResult,
} from "@modelcontextprotocol/client";
import { SRC_DIR, STATE_DIR } from "./paths";
import { VIEW_KEY_HEADER } from "./query-wire";
import { SIGN_IN_PREFIX, loginPath, type SignIn } from "./sign-in";
import type { ServeOptions } from "./server";

type Running = Required<Omit<LockInfo, "viewKey">> & { viewKey?: string };

const START_TIMEOUT_MS = 60_000;
const CLI = path.join(SRC_DIR, "cli.ts");

function running(lock: LockInfo | undefined): lock is Running {
  return lock?.url !== undefined && lock.token !== undefined;
}

async function healthy(lock: Running): Promise<boolean> {
  try {
    const res = await fetch(new URL(`${CONTROL_PREFIX}health`, lock.url), {
      headers: { authorization: `Bearer ${lock.token}` },
    });
    return res.ok;
  } catch {
    return false;
  }
}

function spawnServer(options: ServeOptions): ReturnType<typeof spawn> {
  const log = openSync(LOG, "a");
  const child = spawn(
    process.execPath,
    [
      CLI,
      "page-server",
      "--port",
      String(options.port),
      "--host",
      options.hostname,
      ...(options.ssr === false ? ["--no-ssr"] : []),
      ...(options.config === undefined ? [] : ["--config", options.config]),
    ],
    { detached: true, stdio: ["ignore", log, log] },
  );
  child.unref();
  return child;
}

// The first caller to create LOCK starts the server; everyone else waits for its port.
export async function findOrStartServer(
  options: ServeOptions,
): Promise<Running> {
  mkdirSync(STATE_DIR, { recursive: true });
  const deadline = Date.now() + START_TIMEOUT_MS;
  let started: ReturnType<typeof spawn> | undefined;
  while (Date.now() < deadline) {
    const lock = readLock();
    if (running(lock) && alive(lock.pid) && (await healthy(lock))) return lock;
    if (lock && !alive(lock.pid)) rmSync(LOCK, { force: true });
    else if (!lock) {
      try {
        writeFileSync(LOCK, JSON.stringify({ pid: process.pid }), {
          flag: "wx",
        });
        started = spawnServer(options);
      } catch {
        // Another process created LOCK first.
      }
    } else if (started && started.exitCode !== null) {
      rmSync(LOCK, { force: true });
      throw new Error(`page server exited (${started.exitCode}); see ${LOG}`);
    }
    await Bun.sleep(100);
  }
  throw new Error(`page server did not start within 60s; see ${LOG}`);
}

export class PageServerClient {
  private lock: Running | undefined;

  constructor(private readonly options: ServeOptions) {}

  async baseUrl(): Promise<string> {
    if (!this.lock) await this.connect();
    return this.lock!.url;
  }

  // Sent to the MCP panel, which reads this server's data routes from its host's origin.
  async viewKey(): Promise<string> {
    if (!this.lock) await this.connect();
    const key = this.lock!.viewKey;
    if (!key) throw new Error("page server has no view key; restart it");
    return key;
  }

  async connect(): Promise<void> {
    this.lock = await findOrStartServer(this.options);
    void this.hold(this.lock);
  }

  // The server counts these open responses and exits once none are left.
  private async hold(lock: Running): Promise<void> {
    try {
      const res = await fetch(new URL(`${CONTROL_PREFIX}connect`, lock.url), {
        headers: { authorization: `Bearer ${lock.token}` },
      });
      for await (const chunk of res.body ?? []) void chunk;
    } catch {
      // Server gone; the next call reconnects.
    }
    if (this.lock === lock) this.lock = undefined;
  }

  private async call(route: string, init: RequestInit = {}): Promise<string> {
    if (!this.lock) await this.connect();
    const lock = this.lock!;
    const res = await fetch(new URL(`${CONTROL_PREFIX}${route}`, lock.url), {
      ...init,
      headers: { authorization: `Bearer ${lock.token}` },
    });
    const text = await res.text();
    if (!res.ok) throw new PagesError(text);
    return text;
  }

  async setPage(page: string, mdx: string): Promise<string> {
    const reply: { url: string } = JSON.parse(
      await this.call(`pages/${encodeURIComponent(page)}`, {
        method: "PUT",
        body: JSON.stringify({ mdx }),
      }),
    );
    return reply.url;
  }

  listServers(): Promise<string> {
    return this.call("data/servers");
  }

  addServer(name: string, url: string): Promise<string> {
    return this.call("data/servers", {
      method: "POST",
      body: JSON.stringify({ name, url }),
    });
  }

  removeServer(name: string): Promise<string> {
    return this.call(`data/servers/${encodeURIComponent(name)}`, {
      method: "DELETE",
    });
  }

  listCatalogs(server?: string): Promise<string> {
    const query =
      server === undefined ? "" : `?server=${encodeURIComponent(server)}`;
    return this.call(`data/catalogs${query}`);
  }

  attach(server: string, catalog: string, alias?: string): Promise<string> {
    return this.call("data/attach", {
      method: "POST",
      body: JSON.stringify({ server, catalog, alias }),
    });
  }

  query(sql: string): Promise<string> {
    return this.call("data/query", {
      method: "POST",
      body: JSON.stringify({ sql }),
    });
  }

  execute(sql: string): Promise<string> {
    return this.call("data/execute", {
      method: "POST",
      body: JSON.stringify({ sql }),
    });
  }

  async remoteListing(): Promise<WireListing> {
    const listing: WireListing = JSON.parse(await this.call("data/remote"));
    return listing;
  }

  async remoteTool(
    name: string,
    args: Record<string, unknown>,
  ): Promise<CallToolResult> {
    const result: CallToolResult = JSON.parse(
      await this.call("data/remote/tool", {
        method: "POST",
        body: JSON.stringify({ name, arguments: args }),
      }),
    );
    return result;
  }

  async remotePrompt(
    name: string,
    args: Record<string, string> | undefined,
  ): Promise<GetPromptResult> {
    const result: GetPromptResult = JSON.parse(
      await this.call("data/remote/prompt", {
        method: "POST",
        body: JSON.stringify({ name, arguments: args }),
      }),
    );
    return result;
  }

  async remoteResource(uri: string): Promise<ReadResourceResult> {
    const result: ReadResourceResult = JSON.parse(
      await this.call("data/remote/resource", {
        method: "POST",
        body: JSON.stringify({ uri }),
      }),
    );
    return result;
  }

  removePage(page: string): Promise<string> {
    return this.call(`pages/${encodeURIComponent(page)}`, { method: "DELETE" });
  }

  // The URL that starts sign-in for the server at `wsUrl`; the page server receives the redirect.
  async login(wsUrl: string, returnTo?: string): Promise<string> {
    const reply: { url: string } = JSON.parse(
      await this.call("login", {
        method: "POST",
        body: JSON.stringify({ url: wsUrl, returnTo }),
      }),
    );
    return reply.url;
  }

  // The issuers `page` still needs a sign-in to, each with the link that starts it.
  async signIns(page: string): Promise<{ issuer: string; url: string }[]> {
    const base = await this.baseUrl();
    const res = await fetch(
      new URL(SIGN_IN_PREFIX + encodeURIComponent(page), base),
      { headers: { [VIEW_KEY_HEADER]: await this.viewKey() } },
    );
    const body = await res.text();
    if (!res.ok) throw new PagesError(body);
    const signIns: SignIn[] = JSON.parse(body);
    return signIns.map(({ issuer, alias }) => ({
      issuer,
      url: new URL(loginPath(alias, page), base).href,
    }));
  }

  async listPages(): Promise<{ page: string; url: string }[]> {
    const pages: { page: string; url: string }[] = JSON.parse(
      await this.call("pages"),
    );
    return pages;
  }
}
