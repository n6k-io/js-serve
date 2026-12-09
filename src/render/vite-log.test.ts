import { afterEach, expect, spyOn, test } from "bun:test";
import { stderrLogger } from "./vite-log";

const spies: { mockRestore(): void }[] = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

function capture(method: "log" | "info" | "warn" | "error") {
  const spy = spyOn(console, method).mockImplementation(() => {});
  spies.push(spy);
  return () => spy.mock.calls.map((args) => args.join(" ")).join("\n");
}

test("stderrLogger writes nothing to stdout and drops messages below its level", () => {
  const stdout = [capture("log"), capture("info")];
  const warned = capture("warn");
  const errored = capture("error");
  const log = stderrLogger("warn");
  log.info("INFO");
  log.warn("WARN");
  log.error("ERROR");
  for (const out of stdout) expect(out()).toBe("");
  expect(warned()).toContain("WARN");
  expect(errored()).toContain("ERROR");
  expect(warned() + errored()).not.toContain("INFO");
});

test("stderrLogger sends info to stderr", () => {
  const stdout = capture("log");
  const errored = capture("error");
  stderrLogger("info").info("INFO");
  expect(stdout()).toBe("");
  expect(errored()).toContain("INFO");
});
