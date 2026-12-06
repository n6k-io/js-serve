import { useSyncExternalStore } from "react";
import { CloudAlert, CloudCheck, LoaderCircle } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useDuckDB } from "@n6k.io/ui/duckdb";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@n6k.io/ui/components/ui/popover";
import { SUMMARY_ID, type ServerRender } from "../request";
import { useDataStatus, type DataState } from "../data-tree";

type Level = "none" | "ok" | "pending" | "warn" | "error";
type Row = { label: string; level: Level; detail: string };

const RANK: Record<Level, number> = {
  none: 0,
  ok: 0,
  pending: 1,
  warn: 2,
  error: 3,
};

const DATA: Record<DataState, { level: Level; detail: string }> = {
  connected: { level: "ok", detail: "connected" },
  connecting: { level: "pending", detail: "connecting…" },
  reconnecting: { level: "warn", detail: "reconnecting…" },
  "sign-in": { level: "warn", detail: "waiting for sign-in, see terminal" },
  disconnected: { level: "error", detail: "disconnected" },
  error: { level: "error", detail: "error" },
};

const ICON: Record<Level, LucideIcon> = {
  none: CloudCheck,
  ok: CloudCheck,
  pending: LoaderCircle,
  warn: CloudAlert,
  error: CloudAlert,
};

const ICON_COLOR: Record<Level, string> = {
  none: "text-muted-foreground",
  ok: "text-muted-foreground",
  pending: "text-muted-foreground",
  warn: "text-amber-600",
  error: "text-destructive",
};

const DOT: Record<Level, string> = {
  none: "bg-muted-foreground/40",
  ok: "bg-emerald-500",
  pending: "bg-muted-foreground/40",
  warn: "bg-amber-500",
  error: "bg-destructive",
};

let summary: ServerRender | null | undefined;

function readSummary(): ServerRender | null {
  if (summary === undefined) {
    const text = document.querySelector(`#${SUMMARY_ID}`)?.textContent;
    const parsed: ServerRender | null = text ? JSON.parse(text) : null;
    summary = parsed;
  }
  return summary;
}

const unsubscribe = () => {};
const subscribeNothing = () => unsubscribe;

// Null while hydrating, matching the server render, then the embedded summary.
function useServerRender(): ServerRender | null {
  return useSyncExternalStore(subscribeNothing, readSummary, () => null);
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

function serverRow(render: ServerRender): Row {
  const label = "Server render";
  if (render.error)
    return { label, level: "error", detail: `failed: ${render.error}` };
  if (render.skipped)
    return { label, level: "warn", detail: `no data: ${render.skipped}` };
  const problems = Object.entries(render.failures).map(
    ([alias, message]) => `${alias}: ${message}`,
  );
  if (render.failedReads > 0)
    problems.push(`${plural(render.failedReads, "read")} failed`);
  const done = `${plural(render.reads, "read")} in ${render.ms} ms`;
  return {
    label,
    level: problems.length > 0 ? "warn" : "ok",
    detail: [done, ...problems].join("; "),
  };
}

function useRows(): Row[] {
  const render = useServerRender();
  const { status, error } = useDuckDB();
  const engine: Row = {
    label: "DuckDB",
    level: status === "ready" ? "ok" : status === "error" ? "error" : "pending",
    detail: error ?? (status === "ready" ? "ready" : "starting…"),
  };
  const data = Object.entries(useDataStatus()).map(([alias, state]): Row => ({
    label: alias,
    ...DATA[state],
  }));
  const server = render ? [serverRow(render)] : [];
  if (data.length === 0)
    return [
      ...server,
      engine,
      { label: "Data", level: "none", detail: "no data sources attached" },
    ];
  return [...server, engine, ...data];
}

export function Status() {
  const rows = useRows();
  let level: Level = "ok";
  for (const row of rows) if (RANK[row.level] > RANK[level]) level = row.level;
  const Icon = ICON[level];
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label="Status"
          className={`flex items-center rounded-ui p-1 hover:bg-accent ${ICON_COLOR[level]}`}
        >
          <Icon
            className={`size-4 ${level === "pending" ? "animate-spin" : ""}`}
            aria-hidden
          />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" side="bottom" className="w-80">
        <div className="text-xs font-medium">Status</div>
        <ul className="flex flex-col gap-2">
          {rows.map((row) => (
            <li key={row.label} className="flex items-start gap-2 text-xs">
              <span
                className={`mt-1 size-2 shrink-0 rounded-full ${DOT[row.level]}`}
                aria-hidden
              />
              <div className="min-w-0 flex-1">
                <div className="font-medium">{row.label}</div>
                <div className="break-words text-muted-foreground">
                  {row.detail}
                </div>
              </div>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  );
}
