import path from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { afterEach, expect, test } from "bun:test";
import { DataCore, sourcesConfig } from "./core";
import { listening } from "../mcp/harness";
import { nativeOrReason } from "../native";
import { secretDir } from "../paths";
import { SavedLogins } from "../auth/saved-logins";
import { QUIET } from "../test-kit";

const N6KD = Bun.which("n6kd");

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanup.splice(0).toReversed()) fn();
});

async function locked(): Promise<string> {
  const port = 20_000 + Math.floor(Math.random() * 20_000);
  const proc = Bun.spawn(
    [
      N6KD!,
      "-c",
      "SELECT 1",
      "--api-key",
      "k3y",
      "--addr",
      `127.0.0.1:${port}`,
    ],
    { stdout: "ignore", stderr: "ignore" },
  );
  cleanup.push(() => proc.kill());
  await listening(`http://127.0.0.1:${port}/`);
  return `ws://127.0.0.1:${port}/ws`;
}

test.skipIf(!N6KD)(
  "a page on a server that needs sign-in names its issuer, and later reads do not try the login again",
  async () => {
    const ws = await locked();
    const home = mkdtempSync(path.join(tmpdir(), "n6k-core-"));
    const store = new SavedLogins(secretDir({ HOME: home }));
    let reads = 0;
    const core = new DataCore(
      () => sourcesConfig({ data: { a: ws, b: ws }, tokens: {} }),
      nativeOrReason(QUIET),
      QUIET,
      {
        token: async () => {
          reads++;
          return;
        },
        forget: () => {},
        signInLink: async () => {},
        logout: async () => [],
        issuer: async () => "http://idp/realm",
        stamp: () => store.stamp(),
      },
    );
    cleanup.push(() => {
      core.stop();
      rmSync(home, { recursive: true, force: true });
    });

    const first = await core.engine("p");
    expect(first.signIn).toEqual({
      a: "http://idp/realm",
      b: "http://idp/realm",
    });
    const tried = reads;
    const again = await core.engine("p");
    expect(again.signIn).toEqual(first.signIn);
    expect(reads).toBe(tried);
  },
  60_000,
);
