import { expect, test } from "bun:test";
import { parseConfig } from "./mcp-config";
import { extensionUrl } from "./n6k-url";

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
  ["other: 1\n", "f: unknown key other"],
  ["servers:\n  a b:\n    url: ws://h/ws\n", "f: server name"],
  ["servers:\n  gw: {}\n", "f: server gw: url must be a non-empty string"],
  [
    "aliases:\n  db:\n    server: gw\n    catalog: c\n",
    "f: alias db: no server named gw",
  ],
])("rejects %p", (text, message) => {
  expect(() => parseConfig(text, "f")).toThrow(message);
});

test("extensionUrl", () => {
  expect(extensionUrl("ws://h:1/ws")).toBe("n6k://h:1");
  expect(extensionUrl("wss://h/p/ws")).toBe("n6ks://h/p");
  expect(() => extensionUrl("http://h/ws")).toThrow("must be ws:// or wss://");
});
