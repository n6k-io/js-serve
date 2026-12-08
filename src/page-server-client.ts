import { CONTROL_PREFIX, PING_MS } from "./page-lock";
import {
  findOrStartServer,
  stopServer,
  type Running,
} from "./page-server-process";
import type { Logger } from "./log";
import { PagesError } from "./pages";
import type { WireListing } from "./mcp-remote";
import type {
  CallToolResult,
  GetPromptResult,
  ReadResourceResult,
} from "@modelcontextprotocol/client";
import { VIEW_KEY_HEADER } from "./query-wire";
import { SIGN_IN_PREFIX, loginPath, type SignIn } from "./sign-in";
import type { ServeOptions } from "./server";

export class PageServerClient {
  private lock: Running | undefined;
  private connecting: Promise<Running> | undefined;

  constructor(
    private readonly options: ServeOptions,
    private readonly log?: Logger,
  ) {}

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

  // Finds the running page server or starts one; one attempt at a time.
  connect(): Promise<Running> {
    this.connecting ??= (async () => {
      const lock = await findOrStartServer(this.options);
      this.lock = lock;
      void this.hold(lock);
      return lock;
    })().finally(() => (this.connecting = undefined));
    return this.connecting;
  }

  // Stops the shared page server and starts a new one, which loads the current code.
  async restart(): Promise<void> {
    if (!this.lock) await this.connect();
    const old = this.lock!;
    await stopServer(old);
    if (this.lock === old) this.lock = undefined;
    await this.connect();
  }

  // The server counts these open responses and exits once none are left.
  // It pings every PING_MS; three missed pings, or the connection ending, means
  // it is gone, and this connects again: to it if it still answers, else to a new one.
  private async hold(lock: Running): Promise<void> {
    const abort = new AbortController();
    let last = Date.now();
    const watch = setInterval(() => {
      if (Date.now() - last > PING_MS * 3) abort.abort(new Error("no ping"));
    }, PING_MS);
    let reason: unknown = new Error("connection ended");
    try {
      const res = await fetch(new URL(`${CONTROL_PREFIX}connect`, lock.url), {
        headers: { authorization: `Bearer ${lock.token}` },
        signal: abort.signal,
        timeout: false,
      });
      for await (const chunk of res.body ?? []) {
        void chunk;
        last = Date.now();
      }
    } catch (err) {
      reason = abort.signal.aborted ? abort.signal.reason : err;
    } finally {
      clearInterval(watch);
    }
    if (this.lock !== lock) return;
    this.lock = undefined;
    this.log?.warn({ err: reason, pid: lock.pid }, "lost the page server");
    try {
      const next = await this.connect();
      this.log?.info({ pid: next.pid }, "reconnected to the page server");
    } catch (err) {
      this.log?.error(
        { err },
        "reconnecting to the page server failed; each call tries again",
      );
    }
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

  async setPage(
    page: string,
    mdx: string,
  ): Promise<{ url: string; issues: string[] }> {
    return JSON.parse(
      await this.call(`pages/${encodeURIComponent(page)}`, {
        method: "PUT",
        body: JSON.stringify({ mdx }),
      }),
    );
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

  query(sql: string, timeoutSeconds?: number): Promise<string> {
    return this.call("data/query", {
      method: "POST",
      body: JSON.stringify({ sql, timeout_seconds: timeoutSeconds }),
    });
  }

  execute(sql: string, timeoutSeconds?: number): Promise<string> {
    return this.call("data/execute", {
      method: "POST",
      body: JSON.stringify({ sql, timeout_seconds: timeoutSeconds }),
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

  async listPages(): Promise<{ page: string; title: string; url: string }[]> {
    const pages: { page: string; title: string; url: string }[] = JSON.parse(
      await this.call("pages"),
    );
    return pages;
  }
}
