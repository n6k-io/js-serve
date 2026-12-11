import { expect, test } from "bun:test";
import path from "node:path";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import { configReport } from "./config-report";

function home(): string {
  return mkdtempSync(path.join(os.tmpdir(), "n6k-config-"));
}

test("every location is listed with whether it exists", () => {
  const HOME = home();
  writeFileSync(path.join(mkdirAll(HOME, ".config/n6k"), "token"), "t");
  mkdirAll(HOME, ".local/share/n6k/mcp/pages");

  const out = configReport({ HOME }).join("\n");

  const p = (rel: string) => path.join(HOME, rel);
  expect(out).toContain(`config  ${p(".config/n6k")}`);
  expect(out).toMatch(row("token", p(".config/n6k/token"), "present"));
  expect(out).toMatch(
    row("servers", p(".config/n6k/mcp/servers.yaml"), "missing"),
  );
  expect(out).toMatch(
    row("pages", p(".local/share/n6k/mcp/pages") + path.sep, "present"),
  );
  expect(out).toMatch(
    row("lock", p(".local/state/n6k/mcp/server.lock"), "missing"),
  );
  expect(out).toMatch(
    row("server log", p(".local/state/n6k/mcp/server.log"), "missing"),
  );
  expect(out).toMatch(
    row("mcp log", p(".local/state/n6k/mcp/mcp.log"), "missing"),
  );
  expect(out).toMatch(
    row("extensions", p(".cache/n6k/duckdb") + path.sep, "missing"),
  );
  expect(out).toMatch(
    row("duckdb secrets", p(".duckdb/stored_secrets") + path.sep, "missing"),
  );
});

test("a set XDG variable is named on its base line", () => {
  const HOME = home();
  const xdg = path.join(HOME, "xdg-config");

  const out = configReport({ HOME, XDG_CONFIG_HOME: xdg }).join("\n");

  expect(out).toContain(`config  ${path.join(xdg, "n6k")}`);
  expect(out).toMatch(/XDG_CONFIG_HOME=/);
  expect(out).toMatch(row("token", path.join(xdg, "n6k", "token"), "missing"));
});

function mkdirAll(home: string, rel: string): string {
  const dir = path.join(home, rel);
  mkdirSync(dir, { recursive: true });
  return dir;
}

function row(label: string, file: string, status: string): RegExp {
  const esc = (s: string) =>
    s.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
  return new RegExp(String.raw`${esc(label)}\s+${esc(file)}\s+${status}`);
}
