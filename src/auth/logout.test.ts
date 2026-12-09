import os from "node:os";
import path from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { afterEach, beforeAll, expect, test } from "bun:test";
import { loadNative } from "../native";
import { LogoutError, logout } from "./logout";
import { SavedLogins } from "./saved-logins";

const N6KD = Bun.which("n6kd");
let homes: string[] = [];
beforeAll(() => loadNative(), 60_000);
afterEach(() => {
  for (const h of homes) rmSync(h, { recursive: true, force: true });
  homes = [];
});

function login(scope: string) {
  return {
    scope,
    refreshToken: `r-${scope}`,
    tokenEndpoint: "http://kc/token",
    clientId: "cli",
  };
}

async function seeded() {
  const home = mkdtempSync(path.join(os.tmpdir(), "n6k-home-"));
  homes.push(home);
  const saved = new SavedLogins(path.join(home, ".duckdb", "stored_secrets"));
  await saved.save(login("h1:8080"));
  await saved.save(login("h3"));
  return { home, saved };
}

test("no server lists sign-ins and deletes nothing", async () => {
  const { saved } = await seeded();
  const names = await saved.names();
  const lines = await logout(undefined, false, saved);
  const out = lines.join("\n");
  for (const name of names) expect(out).toContain(name);
  expect(out).toContain("--all");
  expect(await saved.names()).toEqual(names);
});

test("a server removes only its own sign-in", async () => {
  const { saved } = await seeded();
  const out = await logout("ws://h1:8080/ws", false, saved);
  expect(out.join("\n")).toContain("n6kd_login_h1_8080");
  expect(await saved.names()).toEqual(["n6kd_login_h3"]);
});

test("an unknown server or bad URL is an error", async () => {
  const { saved } = await seeded();
  const names = await saved.names();
  for (const server of ["ws://other/ws", "http://h1:8080"])
    await expect(logout(server, false, saved)).rejects.toThrow(LogoutError);
  expect(await saved.names()).toEqual(names);
});

test("a n6ks:// server matches its sign-in", async () => {
  const { saved } = await seeded();
  await logout("n6ks://h3", false, saved);
  expect(await saved.names()).toEqual(["n6kd_login_h1_8080"]);
});

test("--all removes every sign-in", async () => {
  const { saved } = await seeded();
  await logout(undefined, true, saved);
  expect(await saved.names()).toEqual([]);
});

test.skipIf(!N6KD)(
  "n6kd auth logout removes a login n6k-serve stored",
  async () => {
    const { home, saved } = await seeded();
    const proc = Bun.spawn([N6KD!, "auth", "logout", "h1:8080"], {
      env: { ...process.env, HOME: home },
      stderr: "pipe",
    });
    expect(await proc.exited).toBe(0);
    expect(await saved.names()).toEqual(["n6kd_login_h3"]);
  },
  60_000,
);
