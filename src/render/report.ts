import type { RenderCheck, RenderError } from "./ssr";

export const CHECK_WAIT_MS = 1000;
export const MAX_CHECK_MS = 60_000;
const SQL_PREVIEW = 200;

function counted(parts: string[]): string {
  const counts = new Map<string, number>();
  for (const part of parts) counts.set(part, (counts.get(part) ?? 0) + 1);
  return [...counts]
    .map(([part, n]) => (n === 1 ? part : `${part} ×${n}`))
    .join(", ");
}

const indent = (text: string, by = "  ") =>
  text
    .split("\n")
    .map((line) => by + line)
    .join("\n");

// A list item; lines after the first are indented under it.
const item = (text: string) => `- ${text.replaceAll("\n", "\n  ")}`;

export function errorLines(error: RenderError, stacks: boolean): string {
  const head = item(`${error.part ? `${error.part}: ` : ""}${error.message}`);
  if (!stacks) return head;
  const trace = [error.stack, error.componentStack?.replace(/^\n/, "")]
    .filter(Boolean)
    .map((text, i) => (i === 1 ? `Component stack:\n${indent(text!)}` : text!));
  return [head, ...trace.map((text) => indent(text))].join("\n");
}

function sqlOf(sql: string, full: boolean): string {
  const text = sql.trim();
  return full || text.length <= SQL_PREVIEW
    ? text
    : `${text.slice(0, SQL_PREVIEW)}…`;
}

// The reply text for a render check: what was checked, what failed, what was still loading.
export function renderReport(
  check: RenderCheck,
  { page, head, stacks }: { page: string; head: string; stacks: boolean },
): string {
  const checked = ["MDX builds"];
  if (check.sources.length === 0) checked.push("data sources attach");
  const failed = check.errors.length + check.queryErrors.length > 0;
  if (check.hasData && check.pending.length === 0)
    checked.push(
      `${failed ? "parts" : "all parts"} rendered with their data${check.settledMs === undefined ? "" : ` in ${check.settledMs}ms`}`,
    );
  const lines = [`${head} ${checked.join(", ")}.`];
  if (check.sources.length > 0)
    lines.push(
      "Data sources not attached:",
      ...check.sources.map((s) => `- ${s}`),
    );
  if (check.pending.length > 0)
    lines.push(
      check.hasData
        ? `Still loading after ${check.waitMs}ms: ${counted(check.pending)}. To check them, call check_page("${page}", <timeout_ms>).`
        : `Not checked, no data: ${counted(check.pending)}.`,
    );
  if (failed) {
    const hint = stacks
      ? ""
      : `; for stack traces call check_page("${page}", <timeout_ms>)`;
    lines.push(
      `Errors (fix and set_page again${hint}):`,
      ...check.errors.map((e) => errorLines(e, stacks)),
      ...check.queryErrors.map(
        (e) =>
          `${item(`query: ${e.message}`)}\n${indent(sqlOf(e.sql, stacks))}`,
      ),
    );
  }
  return lines.join("\n");
}
