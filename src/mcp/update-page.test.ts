import { expect, test } from "bun:test";
import { setReply } from "./harness";
import { fakePages, mcpClient, textOf } from "../test-kit";

async function withPage(mdx: string) {
  const pages = fakePages();
  const { client } = await mcpClient(pages, { app: false });
  const set = await client.callTool({ name: "set_page", arguments: { mdx } });
  const { id } = setReply(textOf(set));
  const get = async () =>
    textOf(
      await client.callTool({ name: "get_page", arguments: { page: id } }),
    );
  return { client, id, get };
}

test("get_page returns the page's mdx", async () => {
  const { get } = await withPage("# one\n");
  expect(await get()).toBe("# one\n");
});

test("update_page applies its edits and replies like set_page", async () => {
  const { client, id, get } = await withPage("# one\n\ntwo\n");
  const reply = await client.callTool({
    name: "update_page",
    arguments: {
      page: id,
      edits: [
        { old_text: "one", new_text: "uno" },
        { old_text: "two", new_text: "dos" },
      ],
    },
  });
  expect(reply.isError).toBeFalsy();
  expect(setReply(textOf(reply)).id).toBe(id);
  expect(await get()).toBe("# uno\n\ndos\n");
});

test("update_page stores nothing when an edit fails", async () => {
  const { client, id, get } = await withPage("# one\n");
  const reply = await client.callTool({
    name: "update_page",
    arguments: {
      page: id,
      edits: [
        { old_text: "one", new_text: "uno" },
        { old_text: "missing", new_text: "x" },
      ],
    },
  });
  expect(reply.isError).toBe(true);
  expect(textOf(reply)).toContain("edits[1]: old_text not found");
  expect(await get()).toBe("# one\n");
});
