import path from "node:path";
import { readFile } from "node:fs/promises";
import { parseN6kMdx } from "@n6k.io/build/pipeline";
import type { PageJson } from "./page-view";
import type { PageSource } from "./vite-plugin";

// The page as the renderer reads it, parsed from its file on every call, and that value as JSON.
export async function pageData(
  page: PageSource,
): Promise<{ data: PageJson; json: string }> {
  const { slug, mdast, body, state, stateKeys } = await parseN6kMdx(
    await readFile(page.file, "utf8"),
    { slug: path.basename(page.file) },
  );
  const json = JSON.stringify({
    key: page.key,
    mdx: { slug, mdast, body, state, stateKeys },
    layoutProps: page.layoutProps,
    aliases: Object.keys(page.dataSources().data),
  });
  const data: PageJson = JSON.parse(json);
  return { data, json };
}
