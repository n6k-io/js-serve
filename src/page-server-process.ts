import path from "node:path";
import { spawn } from "node:child_process";
import { mkdirSync, openSync, rmSync, writeFileSync } from "node:fs";
import { Auth } from "./auth";
import { codeOf } from "./errors";
import { SERVER_LOG } from "./log";
import {
  CONTROL_PREFIX,
  LOCK,
  alive,
  readLock,
  type LockInfo,
} from "./page-lock";
import { PagesError } from "./pages";
import { SRC_DIR, STATE_DIR } from "./paths";
import type { ServeOptions } from "./server";

type Optional = "started" | "config" | "pagesDir" | "layout";
export type Running = Required<Omit<LockInfo, Optional>> &
  Pick<LockInfo, Optional>;

const START_TIMEOUT_MS = 60_000;
const CLI = path.join(SRC_DIR, "cli.ts");

// The control API takes the root secret, which only the user can read.
export function controlHeaders(): Record<string, string> {
  return { authorization: `Bearer ${Auth.load().root}` };
}

function running(lock: LockInfo | undefined): lock is Running {
  return lock?.url !== undefined;
}

async function healthy(lock: Running): Promise<boolean> {
  try {
    const res = await fetch(new URL(`${CONTROL_PREFIX}health`, lock.url), {
      headers: controlHeaders(),
    });
    return res.ok;
  } catch (err) {
    // Not listening yet, or gone.
    if (codeOf(err) === "ConnectionRefused") return false;
    throw err;
  }
}

function spawnServer(options: ServeOptions): ReturnType<typeof spawn> {
  const log = openSync(SERVER_LOG, "a");
  const child = spawn(
    process.execPath,
    [
      CLI,
      "pages",
      "--mcp",
      "--port",
      String(options.port),
      "--host",
      options.hostname,
      ...(options.ssr === false ? ["--no-ssr"] : []),
      ...(options.config === undefined ? [] : ["--config", options.config]),
      ...(options.pagesDir === undefined
        ? []
        : ["--pages-dir", options.pagesDir]),
      ...(options.layout === undefined ? [] : ["--layout", options.layout]),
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
      } catch (err) {
        if (codeOf(err) !== "EEXIST") throw err;
      }
    } else if (started && started.exitCode !== null) {
      rmSync(LOCK, { force: true });
      throw new Error(
        `page server exited (${started.exitCode}); see ${SERVER_LOG}`,
      );
    }
    await Bun.sleep(100);
  }
  throw new Error(`page server did not start within 60s; see ${SERVER_LOG}`);
}

// Asks the page server to shut down and waits until its process has exited.
export async function stopServer(lock: Running): Promise<void> {
  const res = await fetch(new URL(`${CONTROL_PREFIX}shutdown`, lock.url), {
    method: "POST",
    headers: controlHeaders(),
  });
  if (!res.ok) throw new PagesError(await res.text());
  for (let i = 0; i < 100 && alive(lock.pid); i++) await Bun.sleep(100);
  if (alive(lock.pid))
    throw new PagesError(`page server ${lock.pid} did not stop`);
}

// How many PageServerClients hold a connection to it; undefined from a server older than the count.
export async function clientCount(lock: Running): Promise<number | undefined> {
  const res = await fetch(new URL(`${CONTROL_PREFIX}clients`, lock.url), {
    headers: controlHeaders(),
  });
  return res.ok ? Number(await res.text()) : undefined;
}

// The running page server, if any.
export async function runningServer(): Promise<Running | undefined> {
  const lock = readLock();
  return running(lock) && alive(lock.pid) && (await healthy(lock))
    ? lock
    : undefined;
}
