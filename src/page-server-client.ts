import path from "node:path";
import { spawn } from "node:child_process";
import { mkdirSync, openSync, rmSync, writeFileSync } from "node:fs";
import type { Attach } from "./page-store";
import {
  CONTROL_PREFIX,
  LOCK,
  LOG,
  alive,
  readLock,
  type LockInfo,
} from "./page-lock";
import { PagesError } from "./pages";
import { SRC_DIR, UI_DIR } from "./paths";
import type { ServeOptions } from "./server";

type Running = Required<LockInfo>;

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

export type PageServerOptions = ServeOptions & { oidcLogin: boolean };

function spawnServer(options: PageServerOptions): ReturnType<typeof spawn> {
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
      ...(options.oidcLogin ? ["--oidc-login"] : []),
    ],
    { detached: true, stdio: ["ignore", log, log] },
  );
  child.unref();
  return child;
}

// The first caller to create LOCK starts the server; everyone else waits for its port.
export async function findOrStartServer(
  options: PageServerOptions,
): Promise<Running> {
  mkdirSync(UI_DIR, { recursive: true });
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

  constructor(private readonly options: PageServerOptions) {}

  async baseUrl(): Promise<string> {
    if (!this.lock) await this.connect();
    return this.lock!.url;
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

  async setPage(page: string, mdx: string, attach?: Attach): Promise<string> {
    const reply: { url: string } = JSON.parse(
      await this.call(`pages/${encodeURIComponent(page)}`, {
        method: "PUT",
        body: JSON.stringify({ mdx, attach }),
      }),
    );
    return reply.url;
  }

  removePage(page: string): Promise<string> {
    return this.call(`pages/${encodeURIComponent(page)}`, { method: "DELETE" });
  }

  async listPages(): Promise<{ page: string; url: string }[]> {
    const pages: { page: string; url: string }[] = JSON.parse(
      await this.call("pages"),
    );
    return pages;
  }
}
