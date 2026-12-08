import os from "node:os";
import path from "node:path";
import { chmodSync, mkdtempSync, rmSync, statSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { afterEach, expect, test } from "bun:test";
import { ANY_PAGE, Auth } from "./auth";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function tempFile(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "n6k-auth-"));
  dirs.push(dir);
  return path.join(dir, "n6k", "token");
}

const request = (headers: Record<string, string>) =>
  ({ headers }) as unknown as IncomingMessage;
const URL_ = new URL("http://127.0.0.1/");

test("the secret is created readable by the user alone and reused", () => {
  const file = tempFile();
  const first = Auth.load(file);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
  expect(Auth.load(file).root).toBe(first.root);
});

test("a secret other users can read is refused", () => {
  const file = tempFile();
  Auth.load(file);
  chmodSync(file, 0o644);
  expect(() => Auth.load(file)).toThrow("can be read by other users");
});

test("a page token opens its page until it expires", () => {
  let now = 1_000;
  const auth = new Auth(Buffer.alloc(32, 1), () => now);
  const token = auth.pageToken("p");
  const req = request({ "x-n6k-token": token });
  expect(auth.allows(req, URL_, 1, "p")).toBe(true);
  expect(auth.allows(req, URL_, 1, ANY_PAGE)).toBe(true);
  expect(auth.allows(req, URL_, 1, "q")).toBe(false);
  expect(auth.allows(req, URL_, 1)).toBe(false);
  now += 25 * 3_600_000;
  expect(auth.allows(req, URL_, 1, "p")).toBe(false);
});

test("a token signed with another secret is refused", () => {
  const ours = new Auth(Buffer.alloc(32, 1));
  const theirs = new Auth(Buffer.alloc(32, 2));
  const req = request({ "x-n6k-token": theirs.pageToken("p") });
  expect(ours.allows(req, URL_, 1, "p")).toBe(false);
  expect(ours.allows(req, URL_, 1, ANY_PAGE)).toBe(false);
});

test("only the root secret opens the control API", () => {
  const auth = new Auth(Buffer.alloc(32, 1));
  expect(auth.isRoot(request({ authorization: `Bearer ${auth.root}` }))).toBe(
    true,
  );
  const page = `Bearer ${auth.pageToken("p")}`;
  expect(auth.isRoot(request({ authorization: page }))).toBe(false);
  expect(auth.isRoot(request({}))).toBe(false);
});

test("a session cookie is named for the port it was set on", () => {
  const auth = new Auth(Buffer.alloc(32, 1));
  const cookie = `${auth.cookieName(1)}=${auth.sessionToken()}`;
  expect(auth.allows(request({ cookie }), URL_, 1)).toBe(true);
  expect(auth.allows(request({ cookie }), URL_, 2)).toBe(false);
});
