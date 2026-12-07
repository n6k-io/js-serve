import path from "node:path";
import { readFileSync } from "node:fs";
import { STATE_DIR } from "./paths";

export const LOCK = path.join(STATE_DIR, "server.lock");
export const LOG = path.join(STATE_DIR, "server.log");
export const CONTROL_PREFIX = "/_n6k/control/";

// Holds only `pid` (the starting client's) until the page server is listening.
export type LockInfo = {
  pid: number;
  port?: number;
  url?: string;
  token?: string;
  viewKey?: string;
  version?: string;
};

export function readLock(): LockInfo | undefined {
  try {
    const info: LockInfo = JSON.parse(readFileSync(LOCK, "utf8"));
    return info;
  } catch {
    return undefined;
  }
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
