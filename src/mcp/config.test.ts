import { expect, test } from "bun:test";
import { parseConfig } from "./config";
import { extensionUrl } from "../data/n6k-url";

test("parses servers and aliases", () => {
  expect(
    parseConfig(
      "servers:\n  gw:\n    url: wss://h:1/p/ws\naliases:\n  db:\n    server: gw\n    catalog: memory\n",
      "f",
    ),
  ).toEqual({
    servers: { gw: { url: "wss://h:1/p/ws" } },
    aliases: { db: { server: "gw", catalog: "memory" } },
  });
  expect(parseConfig("", "f")).toEqual({ servers: {}, aliases: {} });
});

test.each([
  "other: 1\n",
  "servers:\n  a b:\n    url: ws://h/ws\n",
  "servers:\n  gw: {}\n",
  "aliases:\n  db:\n    server: gw\n    catalog: c\n",
  "servers:\n  gw:\n    url: ws://h/ws?x=1\n",
  "servers:\n  gw:\n    url: n6k://h?x=1\n",
])("rejects %p", (text) => {
  expect(() => parseConfig(text, "f")).toThrow();
});

test("extensionUrl", () => {
  expect(extensionUrl("ws://h:1/ws")).toBe("n6k://h:1");
  expect(extensionUrl("wss://h/p/ws")).toBe("n6ks://h/p");
  expect(() => extensionUrl("http://h/ws")).toThrow();
});
