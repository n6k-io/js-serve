import { expect, test } from "bun:test";
import { renderReport } from "./render-report";
import type { RenderCheck } from "./ssr";

const clean: RenderCheck = {
  sources: [],
  errors: [],
  queryErrors: [],
  pending: [],
  hasData: false,
  waitMs: 1000,
};

const report = (check: Partial<RenderCheck>, stacks = false) =>
  renderReport(
    { ...clean, ...check },
    { page: "p1", head: "Checked:", stacks },
  );

test("a clean page without data reports the build and its sources", () => {
  expect(report({})).toBe("Checked: MDX builds, data sources attach.");
});

test("a page whose parts all settled reports how long they took", () => {
  expect(report({ hasData: true, settledMs: 42 })).toBe(
    "Checked: MDX builds, data sources attach, all parts rendered with their data in 42ms.",
  );
});

test("sources not attached are listed", () => {
  expect(report({ sources: ["no data for db: refused"] })).toBe(
    "Checked: MDX builds.\nData sources not attached:\n- no data for db: refused",
  );
});

test("pending parts are counted, with a check_page hint only when there is data", () => {
  const pending = ["Table", "Table", "Metric"];
  expect(report({ hasData: true, pending, waitMs: 1000 })).toContain(
    'Still loading after 1000ms: Table ×2, Metric. To check them, call check_page("p1", <timeout_ms>).',
  );
  expect(report({ pending })).toContain(
    "Not checked, no data: Table ×2, Metric.",
  );
});

test("errors without stacks name their part and point at check_page", () => {
  const text = report({
    errors: [
      {
        part: "MetricBase",
        message: "invalid format: x",
        stack: "Error: at here",
        componentStack: "\n    at MetricBase",
      },
    ],
  });
  expect(text).toContain(
    'Errors (fix and set_page again; for stack traces call check_page("p1", <timeout_ms>)):',
  );
  expect(text).toContain("- MetricBase: invalid format: x");
  expect(text).not.toContain("Component stack:");
  expect(text).not.toContain("Error: at here");
});

test("errors with stacks include the stack and component stack", () => {
  const text = report(
    {
      errors: [
        {
          part: "MetricBase",
          message: "invalid format: x",
          stack: "Error: at here",
          componentStack: "\n    at MetricBase",
        },
      ],
    },
    true,
  );
  expect(text).toContain("Errors (fix and set_page again):");
  expect(text).toContain("  Error: at here");
  expect(text).toContain("  Component stack:\n        at MetricBase");
});

test("query errors show their SQL, cut short unless stacks are asked for", () => {
  const sql = `SELECT ${"x".repeat(300)}`;
  const short = report({ queryErrors: [{ sql, message: "no table" }] });
  expect(short).toContain("- query: no table");
  expect(short).toContain(`  ${sql.slice(0, 200)}…`);
  expect(short).not.toContain(sql);
  const full = report({ queryErrors: [{ sql, message: "no table" }] }, true);
  expect(full).toContain(`  ${sql}`);
});

test("failed parts with data are not reported as all rendered", () => {
  const text = report({
    hasData: true,
    errors: [{ message: "boom" }],
  });
  expect(text).toStartWith(
    "Checked: MDX builds, data sources attach, parts rendered with their data.",
  );
});
