import { expect, test } from "bun:test";
import type { WireListing } from "./remote-forwarding";
import { fakePages, mcpClient, textOf } from "../test-kit";

const EMPTY: WireListing = {
  tools: [],
  prompts: [],
  resources: [],
  errors: {},
};

const SHOP: WireListing = {
  tools: [
    {
      name: "shop_lookup",
      description: "look one up",
      inputSchema: {
        type: "object",
        properties: { id: { type: "number" } },
        required: ["id"],
      },
    },
  ],
  prompts: [
    {
      name: "shop_open_orders",
      arguments: [{ name: "customer", required: false }],
    },
  ],
  resources: [{ name: "app", uri: "n6k://shop/app", mimeType: "text/plain" }],
  errors: {},
};

function remotes(listing: { current: WireListing }) {
  const forwarded: { kind: string; name: string; args: unknown }[] = [];
  const pages = fakePages({
    remoteListing: async () => listing.current,
    remoteTool: async (name: string, args: unknown) => {
      forwarded.push({ kind: "tool", name, args });
      return { content: [{ type: "text", text: "from shop" }] };
    },
    remotePrompt: async (name: string, args: unknown) => {
      forwarded.push({ kind: "prompt", name, args });
      return {
        messages: [
          { role: "user", content: { type: "text", text: "from shop" } },
        ],
      };
    },
    remoteResource: async (uri: string) => {
      forwarded.push({ kind: "resource", name: uri, args: undefined });
      return { contents: [{ uri, text: "from shop" }] };
    },
    addServer: async () => "added",
    removeServer: async () => "removed",
  });
  return { pages, forwarded };
}

test("a server's tools, prompts and docs are served here and forwarded to the page server", async () => {
  const { pages, forwarded } = remotes({ current: SHOP });
  const { client, sync } = await mcpClient(pages);
  await sync();

  const { tools } = await client.listTools();
  expect(tools.map((t) => t.name)).toContain("shop_lookup");
  const called = await client.callTool({
    name: "shop_lookup",
    arguments: { id: 7 },
  });
  expect(textOf(called)).toBe("from shop");

  const { prompts } = await client.listPrompts();
  expect(prompts.map((p) => p.name)).toEqual(["shop_open_orders"]);
  await client.getPrompt({
    name: "shop_open_orders",
    arguments: { customer: "Ada" },
  });

  const { resources } = await client.listResources();
  expect(resources.map((r) => r.uri)).toEqual(["n6k://shop/app"]);
  const read = await client.readResource({ uri: "n6k://shop/app" });
  expect(read.contents.length).toBe(1);

  expect(forwarded).toEqual([
    { kind: "tool", name: "shop_lookup", args: { id: 7 } },
    { kind: "prompt", name: "shop_open_orders", args: { customer: "Ada" } },
    { kind: "resource", name: "n6k://shop/app", args: undefined },
  ]);
});

test("adding or removing a server brings its tools and prompts or takes them away", async () => {
  const listing = { current: EMPTY };
  const { pages } = remotes(listing);
  const { client, notifications } = await mcpClient(pages);
  const toolNames = async () => {
    const { tools } = await client.listTools();
    return tools.map((t) => t.name);
  };

  expect(await toolNames()).not.toContain("shop_lookup");
  listing.current = SHOP;
  await client.callTool({
    name: "add_server",
    arguments: { name: "shop", url: "n6k://h:1" },
  });
  expect(await toolNames()).toContain("shop_lookup");
  expect(notifications).toContain("notifications/tools/list_changed");

  listing.current = EMPTY;
  await client.callTool({ name: "remove_server", arguments: { name: "shop" } });
  expect(await toolNames()).not.toContain("shop_lookup");
  const { prompts } = await client.listPrompts();
  expect(prompts).toEqual([]);
});

test("a failed listing keeps the tools already served", async () => {
  let fail = false;
  const pages = fakePages({
    remoteListing: async () => {
      if (fail) throw new Error("page server gone");
      return SHOP;
    },
  });
  const { client, sync } = await mcpClient(pages);
  await sync();
  fail = true;
  await sync();
  const { tools } = await client.listTools();
  expect(tools.map((t) => t.name)).toContain("shop_lookup");
});
