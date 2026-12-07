import { LOG } from "../page-lock";
import {
  findOrStartServer,
  runningServer,
  stopServer,
  type Running,
} from "../page-server-process";
import { PAGES_DIR } from "../paths";
import type { ServeOptions } from "../server";

function uptime(ms: number): string {
  const s = Math.floor(ms / 1000);
  const parts = [
    [Math.floor(s / 86_400), "d"],
    [Math.floor((s % 86_400) / 3600), "h"],
    [Math.floor((s % 3600) / 60), "m"],
    [s % 60, "s"],
  ] as const;
  const shown = parts.filter(([n], i) => n > 0 || i === parts.length - 1);
  return shown.map(([n, unit]) => `${n}${unit}`).join(" ");
}

function describe(lock: Running): string[] {
  const rows: [string, string][] = [
    ["pid", String(lock.pid)],
    [
      "uptime",
      lock.started === undefined
        ? "unknown"
        : uptime(Date.now() - lock.started),
    ],
    ["url", lock.url],
    ["version", lock.version],
    ["config", lock.config ?? "unknown"],
    ["log", LOG],
    ["pages", PAGES_DIR],
  ];
  return rows.map(([k, v]) => `${k.padEnd(8)} ${v}`);
}

export async function serverInfo(): Promise<string[]> {
  const lock = await runningServer();
  return lock ? describe(lock) : ["no page server running"];
}

// A running server comes back on its own port with its own config.
export async function restartServer(defaults: ServeOptions): Promise<string[]> {
  const lock = await runningServer();
  let options = defaults;
  if (lock) {
    options = {
      ...defaults,
      hostname: new URL(lock.url).hostname,
      port: lock.port,
      ...(lock.config !== undefined && { config: lock.config }),
    };
    await stopServer(lock);
  }
  const started = await findOrStartServer(options);
  return [
    lock ? `restarted (was pid ${lock.pid})` : "started",
    ...describe(started),
  ];
}
