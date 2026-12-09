import { createLogger, type Logger, type LogLevel } from "vite";

// stdout carries the MCP stdio transport.
export function stderrLogger(level: LogLevel): Logger {
  return createLogger(level, {
    allowClearScreen: false,
    console: { ...console, log: console.error },
  });
}
