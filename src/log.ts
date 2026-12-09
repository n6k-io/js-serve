import path from "node:path";
import { mkdirSync, renameSync, statSync } from "node:fs";
import pino, { type Logger } from "pino";
import { codeOf } from "./errors";
import { STATE_DIR } from "./paths";

export type { Logger } from "pino";

export const SERVER_LOG = path.join(STATE_DIR, "server.log");
export const MCP_LOG = path.join(STATE_DIR, "mcp.log");

const ROTATE_BYTES = 10 * 1024 * 1024;

function rotate(file: string): void {
  let size: number;
  try {
    size = statSync(file).size;
  } catch (err) {
    if (codeOf(err) === "ENOENT") return;
    throw err;
  }
  if (size > ROTATE_BYTES) renameSync(file, `${file}.1`);
}

// JSON lines appended to file by every process that opens it; each line has pid and time.
export function openLog(file: string, name: string): Logger {
  mkdirSync(path.dirname(file), { recursive: true });
  rotate(file);
  return pino(
    { name, base: { pid: process.pid } },
    pino.destination({ dest: file, append: true, sync: true, mode: 0o600 }),
  );
}

// JSON lines on stderr at warn and above, for a command run in a terminal.
export function stderrLog(name: string): Logger {
  return pino({ name, level: "warn" }, pino.destination(2));
}

// For a value logged as an argument: long strings are cut.
export function brief(value: unknown, max = 500): unknown {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  if (text === undefined) return value;
  return text.length > max
    ? `${text.slice(0, max)}… (${text.length} chars)`
    : value;
}
