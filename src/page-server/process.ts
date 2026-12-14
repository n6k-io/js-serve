import path from "node:path";
import { spawn } from "node:child_process";
import { openSync, rmSync, writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import find from "find-process";
import { Auth } from "../auth/auth";
import { codeOf, messageOf } from "../errors";
import { SERVER_LOG } from "../log";
import {
  CONTROL_PREFIX,
  CONTROL_PROTOCOL,
  LOCK,
  alive,
  readLock,
  type LockInfo,
} from "./lock";
import { PagesError } from "./pages";
import { STATE_DIR, mcpPagesDir, privateDir } from "../paths";
import type { ServeOptions } from "../http/server";

type Optional = "started" | "config" | "pagesDir" | "protocol";
export type Running = Required<Omit<LockInfo, Optional>> &
  Pick<LockInfo, Optional>;

const START_TIMEOUT_MS = 60_000;
const CONTROL_TIMEOUT_MS = 2000;
const STOP_WAIT_MS = 2000;
const HERE = fileURLToPath(import.meta.url);
const CLI = path.join(path.dirname(HERE), "..", `cli${path.extname(HERE)}`);

// The control API takes the root secret, which only the user can read.
export function controlHeaders(): Record<string, string> {
  return { authorization: `Bearer ${Auth.load().root}` };
}

function running(lock: LockInfo | undefined): lock is Running {
  return lock?.url !== undefined;
}

// True once it answers; false while it is not listening. Throws when it
// answers with anything but 200, or not at all.
async function healthy(lock: Running): Promise<boolean> {
  let res: Response;
  try {
    res = await fetch(new URL(`${CONTROL_PREFIX}health`, lock.url), {
      headers: controlHeaders(),
      signal: AbortSignal.timeout(CONTROL_TIMEOUT_MS),
    });
  } catch (err) {
    if (codeOf(err) === "ConnectionRefused") return false;
    throw new PagesError(
      `page server pid ${lock.pid} unreachable: ${messageOf(err)}. If this persists, call restart_server.`,
    );
  }
  if (res.ok) return true;
  if (res.status === 403)
    throw new PagesError(
      `page server pid ${lock.pid} rejected the control token (403). Call restart_server.`,
    );
  throw new PagesError(
    `page server pid ${lock.pid} unreachable: health returned ${res.status}. If this persists, call restart_server.`,
  );
}

async function commandOf(pid: number): Promise<string> {
  const [found] = await find("pid", pid);
  return found?.cmd ?? "";
}

// The pid in a lock may have been reused by an unrelated process.
async function ours(pid: number): Promise<boolean> {
  const command = await commandOf(pid);
  return command.includes(CLI);
}

async function portOwner(port: number): Promise<number | undefined> {
  const [found] = await find("port", port);
  return found?.pid;
}

function dropLock(pid: number): void {
  if (readLock()?.pid === pid) rmSync(LOCK, { force: true });
}

async function exited(pid: number, ms: number): Promise<boolean> {
  for (let waited = 0; waited < ms && alive(pid); waited += 100)
    await sleep(100);
  return !alive(pid);
}

function spawnServer(options: ServeOptions): ReturnType<typeof spawn> {
  const log = openSync(SERVER_LOG, "a", 0o600);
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
      ...(options.dev ? ["--dev"] : []),
      ...(options.config === undefined ? [] : ["--config", options.config]),
      ...(options.pagesDir === undefined
        ? []
        : ["--pages-dir", options.pagesDir]),
    ],
    {
      detached: true,
      stdio: ["ignore", log, log],
      // The compute DuckDB's serve call holds one libuv worker for good.
      env: { UV_THREADPOOL_SIZE: "8", ...process.env },
    },
  );
  child.unref();
  return child;
}

async function exitError(code: number, port: number): Promise<PagesError> {
  const owner = port === 0 ? undefined : await portOwner(port);
  if (owner !== undefined && !(await ours(owner)))
    return new PagesError(
      `port ${port} is in use by pid ${owner} (${await commandOf(owner)}); not an n6k page server. Free the port or pass --port.`,
    );
  return new PagesError(
    `page server exited (code ${code}); see ${SERVER_LOG}. Call restart_server.`,
  );
}

// The first caller to create LOCK starts the server; everyone else waits for its port.
// A server from code with another CONTROL_PROTOCOL is stopped and replaced.
export async function findOrStartServer(
  options: ServeOptions,
): Promise<Running> {
  privateDir(STATE_DIR);
  privateDir(path.dirname(mcpPagesDir()));
  const deadline = Date.now() + START_TIMEOUT_MS;
  let started: ReturnType<typeof spawn> | undefined;
  while (Date.now() < deadline) {
    const lock = readLock();
    if (running(lock) && alive(lock.pid)) {
      if (lock.protocol !== CONTROL_PROTOCOL) {
        await stopServer(lock);
        continue;
      }
      if (await healthy(lock)) return lock;
    } else if (lock && !alive(lock.pid)) rmSync(LOCK, { force: true });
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
      throw await exitError(started.exitCode, options.port);
    }
    await sleep(100);
  }
  throw new PagesError(
    `page server did not start within ${START_TIMEOUT_MS / 1000}s; see ${SERVER_LOG}. Call restart_server.`,
  );
}

// Asks the page server to shut down; one that does not (other code, other
// token, hung) is signalled, if the pid is still ours.
async function stopServer(lock: Running): Promise<void> {
  try {
    await fetch(new URL(`${CONTROL_PREFIX}shutdown`, lock.url), {
      method: "POST",
      headers: controlHeaders(),
      signal: AbortSignal.timeout(CONTROL_TIMEOUT_MS),
    });
  } catch {
    // Signalled below if it is still running.
  }
  if (!(await exited(lock.pid, STOP_WAIT_MS)) && (await ours(lock.pid))) {
    process.kill(lock.pid, "SIGTERM");
    if (!(await exited(lock.pid, STOP_WAIT_MS)))
      process.kill(lock.pid, "SIGKILL");
    if (!(await exited(lock.pid, STOP_WAIT_MS)))
      throw new PagesError(`page server ${lock.pid} did not stop`);
  }
  dropLock(lock.pid);
}

// How many PageServerClients hold a connection to it; undefined from a server older than the count.
export async function clientCount(lock: Running): Promise<number | undefined> {
  const res = await fetch(new URL(`${CONTROL_PREFIX}clients`, lock.url), {
    headers: controlHeaders(),
  });
  return res.ok ? Number(await res.text()) : undefined;
}

// The page server named by the lock, if its process is alive; it may not answer.
export function lockedServer(): Running | undefined {
  const lock = readLock();
  return running(lock) && alive(lock.pid) ? lock : undefined;
}

// A restarted server comes back on its own port with its own config.
function optionsOf(lock: Running, defaults: ServeOptions): ServeOptions {
  return {
    ...defaults,
    hostname: new URL(lock.url).hostname,
    port: lock.port,
    ...(lock.config !== undefined && { config: lock.config }),
    ...(lock.pagesDir !== undefined && { pagesDir: lock.pagesDir }),
  };
}

// Stops the locked server, whatever state it is in, and starts one with the current code.
export async function restartServer(
  defaults: ServeOptions,
): Promise<{ was: Running | undefined; started: Running }> {
  const was = lockedServer();
  if (was) await stopServer(was);
  const options = was ? optionsOf(was, defaults) : defaults;
  return { was, started: await findOrStartServer(options) };
}

// Why the locked server cannot be used, or undefined when it answers.
export async function healthIssue(lock: Running): Promise<string | undefined> {
  if (lock.protocol !== CONTROL_PROTOCOL)
    return `control protocol ${lock.protocol ?? "none"}, this client speaks ${CONTROL_PROTOCOL}`;
  try {
    return (await healthy(lock)) ? undefined : "not listening";
  } catch (err) {
    return messageOf(err);
  }
}
