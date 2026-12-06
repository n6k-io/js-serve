import { createLogger, type Logger } from "vite";

function logToStderr(msg: string): void {
  console.error(msg);
}

// stdout carries the MCP stdio transport.
export function stderrLogger(): Logger {
  const base = createLogger("info", { allowClearScreen: false });
  return {
    ...base,
    info: logToStderr,
    warn: logToStderr,
    warnOnce: logToStderr,
    error: logToStderr,
  };
}
