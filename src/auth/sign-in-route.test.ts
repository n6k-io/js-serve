import { expect, test } from "bun:test";
import { builtRender } from "../http/site-route";
import { readClientEntries } from "../http/client-route";
import { loginPage, tokenPage } from "./sign-in-route";

const render = builtRender(readClientEntries());

const rootCss =
  /<link rel="stylesheet"[^>]*href="\/_n6k\/client\/assets\/globals-[\w-]+\.css"/;

test("the token page keeps the query, drops the old token, and is styled by the root CSS", async () => {
  const html = await tokenPage(
    render,
    new URL("http://127.0.0.1:1/p/?view=source&token=old"),
  );
  expect(html).toContain("<title>Access link needed</title>");
  expect(html).toContain('action="/p/"');
  expect(html).toContain('<input type="hidden" name="view" value="source"/>');
  expect(html).not.toContain('value="old"');
  expect(html).toContain('name="token"');
  expect(html).toMatch(rootCss);
  expect(html).not.toContain("<style");
});

test("the sign-in page links each server's login with the page to return to", async () => {
  const html = await loginPage(
    render,
    [{ issuer: "https://id.example/realms/acme", alias: "db" }],
    "p",
    "http://127.0.0.1:1/p/",
  );
  expect(html).toContain("Sign in to acme");
  expect(html).toContain(
    'href="/_n6k/login/db?page=p&amp;returnTo=http%3A%2F%2F127.0.0.1%3A1%2Fp%2F"',
  );
  expect(html).toMatch(rootCss);
});
