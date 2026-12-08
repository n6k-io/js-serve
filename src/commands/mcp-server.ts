import { SERVER_LOG } from "../log";
import {
  clientCount,
  healthIssue,
  lockedServer,
  restartServer as restart,
  type Running,
} from "../page-server-process";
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

function describe(lock: Running, clients?: string): string[] {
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
    ["protocol", String(lock.protocol ?? "none")],
    ["config", lock.config ?? "unknown"],
    ["log", SERVER_LOG],
    ["pages", lock.pagesDir ?? "unknown"],
    ["layout", lock.layout ?? "unknown"],
  ];
  if (clients !== undefined) rows.push(["clients", clients]);
  return rows.map(([k, v]) => `${k.padEnd(8)} ${v}`);
}

export async function serverInfo(): Promise<string[]> {
  const lock = lockedServer();
  if (!lock) return ["no page server running"];
  const issue = await healthIssue(lock);
  if (issue !== undefined)
    return [...describe(lock), `${"health".padEnd(8)} ${issue}`];
  const clients = await clientCount(lock);
  return describe(
    lock,
    clients === undefined ? "unknown (restart the server)" : String(clients),
  );
}

export async function restartServer(defaults: ServeOptions): Promise<string[]> {
  const { was, started } = await restart(defaults);
  return [
    was ? `restarted (was pid ${was.pid})` : "started",
    ...describe(started),
  ];
}
