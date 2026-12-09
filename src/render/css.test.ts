import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { cssReads, invalidateCss, pageCss } from "./css";
import { DEFAULT_LAYOUT, RENDER_DIR } from "../paths";

// Built at runtime: this file sits in a folder the CSS scans.
const WIDTH = `${1000 + 234}px`;

let dir: string;
let file: string;

beforeAll(() => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), "n6k-css-")));
  file = path.join(dir, "page.mdx");
  writeFileSync(file, "# page\n");
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

test("builds a page's CSS once until a file it scans changes", async () => {
  const first = pageCss(file, DEFAULT_LAYOUT);
  expect(pageCss(file, DEFAULT_LAYOUT)).toBe(first);
  await first;
  invalidateCss(path.join(tmpdir(), "elsewhere", "x.tsx"));
  expect(pageCss(file, DEFAULT_LAYOUT)).toBe(first);
  const sibling = path.join(dir, "chart.tsx");
  writeFileSync(
    sibling,
    `export default () => <div className="w-[${WIDTH}]" />;\n`,
  );
  invalidateCss(sibling);
  const second = pageCss(file, DEFAULT_LAYOUT);
  expect(second).not.toBe(first);
  expect(await first).not.toContain(WIDTH);
  expect(await second).toContain(WIDTH);
}, 60_000);

test("a page's CSS reads its own folder, the layout's and the server's source", async () => {
  await pageCss(file, DEFAULT_LAYOUT);
  expect(cssReads(file, DEFAULT_LAYOUT, path.join(dir, "chart.tsx"))).toBe(
    true,
  );
  expect(
    cssReads(
      file,
      DEFAULT_LAYOUT,
      path.join(realpathSync(RENDER_DIR), "chrome", "menu.tsx"),
    ),
  ).toBe(true);
  expect(
    cssReads(file, DEFAULT_LAYOUT, path.join(tmpdir(), "elsewhere", "x.tsx")),
  ).toBe(false);
}, 60_000);
