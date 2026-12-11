import { expect, test } from "bun:test";
import {
  MAX_PANEL_ERRORS,
  MAX_PANEL_ERROR_CHARS,
  PanelErrors,
  errorOf,
} from "./panel-errors";

test("errorOf keeps an Error's name, message and stack", () => {
  const err = new TypeError("boom");
  expect(errorOf(err)).toEqual({
    name: "TypeError",
    message: "boom",
    stack: err.stack,
  });
});

test("errorOf turns a thrown non-Error into a message", () => {
  expect(errorOf("nope")).toEqual({ message: "nope" });
});

test("errorOf cuts long messages and stacks", () => {
  const err = new Error("m".repeat(MAX_PANEL_ERROR_CHARS * 2));
  err.stack = "s".repeat(MAX_PANEL_ERROR_CHARS * 2);
  const { message, stack } = errorOf(err);
  expect(message.length).toBeLessThanOrEqual(MAX_PANEL_ERROR_CHARS + 1);
  expect(stack!.length).toBeLessThanOrEqual(MAX_PANEL_ERROR_CHARS + 1);
});

test("errors before the server is known are held, then sent in order", () => {
  const sent: unknown[] = [];
  const errors = new PanelErrors();
  errors.report(new Error("a"), "error");
  errors.report(new Error("b"), "unhandledrejection");
  expect(sent).toHaveLength(0);
  errors.connect((body) => sent.push(body));
  expect(sent).toEqual([
    { error: expect.objectContaining({ message: "a" }), source: "error" },
    {
      error: expect.objectContaining({ message: "b" }),
      source: "unhandledrejection",
    },
  ]);
  errors.report(new Error("c"), "error");
  expect(sent).toHaveLength(3);
});

test("a panel sends at most MAX_PANEL_ERRORS errors", () => {
  const sent: unknown[] = [];
  const errors = new PanelErrors();
  errors.connect((body) => sent.push(body));
  for (let i = 0; i < MAX_PANEL_ERRORS + 5; i++)
    errors.report(new Error(String(i)), "error");
  expect(sent).toHaveLength(MAX_PANEL_ERRORS);
});
