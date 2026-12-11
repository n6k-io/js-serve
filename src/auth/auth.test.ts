import os from "node:os";
import path from "node:path";
import { chmodSync, mkdtempSync, rmSync, statSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { afterEach, expect, test } from "bun:test";
import { ANY_PAGE, Auth, TOKEN_PARAM } from "./auth";
import { fakeRes } from "../test-kit";

const unixTest = test.skipIf(process.platform === "win32");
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

unixTest("the secret is created readable by the user alone and reused", () => {
  const file = tempFile();
  const first = Auth.load(file);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
  expect(Auth.load(file).root).toBe(first.root);
});

unixTest("a secret other users can read is refused", () => {
  const file = tempFile();
  Auth.load(file);
  chmodSync(file, 0o644);
  expect(() => Auth.load(file)).toThrow();
});

test("a page token opens its page until it expires", () => {
  let now = 1000;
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

function exchanged(auth: Auth, token: string, port = 1) {
  const res = fakeRes();
  const url = new URL(`http://127.0.0.1/a/?x=1&${TOKEN_PARAM}=${token}`);
  const answered = auth.exchange(res, url, port);
  const cookie = (res.headers["set-cookie"] ?? "").split(";", 1)[0]!;
  return { answered, res, cookie };
}

test("a ?token= navigation with the root secret is traded for a session cookie", () => {
  const auth = new Auth(Buffer.alloc(32, 1));
  const { answered, res, cookie } = exchanged(auth, auth.root);
  expect(answered).toBe(true);
  expect(res.status).toBe(303);
  expect(res.headers.location).toBe("/a/?x=1");
  expect(res.headers["set-cookie"]).toContain("HttpOnly");
  expect(res.headers["set-cookie"]).toContain("SameSite=Strict");
  expect(auth.allows(request({ cookie }), URL_, 1)).toBe(true);
  expect(auth.allows(request({ cookie }), URL_, 1, "q")).toBe(true);
  expect(auth.allows(request({ cookie }), URL_, 2)).toBe(false);
  expect(auth.allows(request({ cookie: `${cookie}x` }), URL_, 1)).toBe(false);
});

test("a ?token= navigation with a page token opens only that page", () => {
  const auth = new Auth(Buffer.alloc(32, 1));
  const { answered, res, cookie } = exchanged(auth, auth.pageToken("p"));
  expect(answered).toBe(true);
  expect(res.status).toBe(303);
  const req = request({ cookie });
  expect(auth.allows(req, URL_, 1, "p")).toBe(true);
  expect(auth.allows(req, URL_, 1, ANY_PAGE)).toBe(true);
  expect(auth.allows(req, URL_, 1, "q")).toBe(false);
  expect(auth.allows(req, URL_, 1)).toBe(false);
  expect(auth.allows(req, URL_, 2, "p")).toBe(false);
});

test("a navigation without a valid ?token= is left to the route", () => {
  const auth = new Auth(Buffer.alloc(32, 1));
  const theirs = new Auth(Buffer.alloc(32, 2));
  for (const token of [theirs.root, theirs.pageToken("p"), "junk"]) {
    const { answered, res } = exchanged(auth, token);
    expect(answered).toBe(false);
    expect(res.status).toBeUndefined();
  }
  const res = fakeRes();
  expect(auth.exchange(res, URL_, 1)).toBe(false);
});
