import { expect, test } from "bun:test";
import { SignInLinks } from "./sign-in-links";

const BASE = "http://127.0.0.1:54761/";

test("a link is unguessable from the host and resolves back to its server", () => {
  const links = new SignInLinks();
  const link = links.link("wss://data.example:9000/x", BASE);
  expect(link).not.toContain("data.example");
  const id = new URL(link).pathname.split("/").at(-1)!;
  expect(id.length).toBeGreaterThanOrEqual(22);
  expect(links.url(id)).toBe("wss://data.example:9000/x");
});

test("asking again for the same server reuses its link", () => {
  const links = new SignInLinks();
  const url = "wss://data.example:9000/x";
  expect(links.link(url, BASE)).toBe(links.link(url, BASE));
});

test("a host is not a valid id", () => {
  const links = new SignInLinks();
  links.link("wss://data.example:9000/x", BASE);
  expect(() => links.url("data.example:9000")).toThrow();
});
