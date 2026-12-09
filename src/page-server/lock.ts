import path from "node:path";
import { readFileSync } from "node:fs";
import { codeOf } from "../errors";
import { STATE_DIR } from "../paths";

// Fixed when this module loads: later changes to HOME do not move it.
export const LOCK = path.join(STATE_DIR, "server.lock");
export const CONTROL_PREFIX = "/_n6k/control/";
// The page server writes a line this often on each held connection.
export const PING_MS = 10_000;
// Bump on any change to the contract between PageServerClient and the page
// server (auth, control routes, wire shapes): a client replaces a server whose
// lock carries another value.
export const CONTROL_PROTOCOL = 1;

// Holds only `pid` (the starting client's) until the page server is listening.
export type LockInfo = {
  pid: number;
  port?: number;
  url?: string;
  version?: string;
  protocol?: number;
  // ms since the epoch.
  started?: number;
  config?: string;
  pagesDir?: string;
};

export function readLock(file = LOCK): LockInfo | undefined {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (err) {
    if (codeOf(err) === "ENOENT") return undefined;
    throw err;
  }
  // Empty between the "wx" create and its write.
  if (text === "") return undefined;
  const info: LockInfo = JSON.parse(text);
  return info;
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = codeOf(err);
    if (code === "ESRCH") return false;
    if (code === "EPERM") return true;
    throw err;
  }
}
