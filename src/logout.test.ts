import os from "node:os";
import path from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { afterEach, expect, test } from "bun:test";
import { LogoutError, logout } from "./logout";
import { SavedLogins } from "./saved-logins";

const N6KD = Bun.which("n6kd");
let homes: string[] = [];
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
  expect(await logout(undefined, false, saved)).toEqual([
    `saved sign-ins in ${saved.dir}:`,
    "  n6kd_login_h1_8080",
    "  n6kd_login_h3",
    "",
    "sign out with: n6k-serve logout n6k://host[:port] | --all",
  ]);
  expect(await saved.names()).toHaveLength(2);
});

test("a server removes only its own sign-in", async () => {
  const { saved } = await seeded();
  expect(await logout("ws://h1:8080/ws", false, saved)).toEqual([
    "signed out:",
    "  n6kd_login_h1_8080",
  ]);
  expect(await saved.names()).toEqual(["n6kd_login_h3"]);
});

test("an unknown server or bad URL is an error", async () => {
  const { saved } = await seeded();
  await expect(logout("ws://other/ws", false, saved)).rejects.toThrow(
    new LogoutError("no saved sign-in for other"),
  );
  await expect(logout("http://h1:8080", false, saved)).rejects.toThrow(
    LogoutError,
  );
});

test("a n6ks:// server matches its sign-in", async () => {
  const { saved } = await seeded();
  expect(await logout("n6ks://h3", false, saved)).toEqual([
    "signed out:",
    "  n6kd_login_h3",
  ]);
});

test("--all removes every sign-in", async () => {
  const { saved } = await seeded();
  const out = await logout(undefined, true, saved);
  expect(out).toEqual([
    "signed out:",
    "  n6kd_login_h1_8080",
    "  n6kd_login_h3",
  ]);
  expect(await logout(undefined, false, saved)).toEqual(["no saved sign-ins"]);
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
