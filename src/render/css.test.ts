import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { cssReads, invalidateCss, pageCss } from "./css";
import { RENDER_DIR } from "../paths";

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
  const first = pageCss(file);
  expect(pageCss(file)).toBe(first);
  await first;
  invalidateCss(path.join(tmpdir(), "elsewhere", "x.tsx"));
  expect(pageCss(file)).toBe(first);
  const sibling = path.join(dir, "chart.tsx");
  writeFileSync(
    sibling,
    `export default () => <div className="w-[${WIDTH}]" />;\n`,
  );
  invalidateCss(sibling);
  const second = pageCss(file);
  expect(second).not.toBe(first);
  expect(await first).not.toContain(WIDTH);
  expect(await second).toContain(WIDTH);
}, 60_000);

test("a page's CSS reads only its own folder", async () => {
  await pageCss(file);
  expect(cssReads(file, path.join(dir, "chart.tsx"))).toBe(true);
  expect(
    cssReads(file, path.join(realpathSync(RENDER_DIR), "chrome", "menu.tsx")),
  ).toBe(false);
  expect(cssReads(file, path.join(tmpdir(), "elsewhere", "x.tsx"))).toBe(false);
}, 60_000);

test("a page's CSS holds only its own utilities and the theme variables they use", async () => {
  const own = realpathSync(mkdtempSync(path.join(tmpdir(), "n6k-css-")));
  try {
    const mdx = path.join(own, "page.mdx");
    writeFileSync(
      mdx,
      '<div className="bg-red-500 prose dark:text-primary" />\n',
    );
    const css = await pageCss(mdx);
    expect(css).toContain(".bg-red-500");
    expect(css).toContain("--color-red-500:");
    expect(css).toContain(".prose");
    expect(css).toContain(".dark");
    expect(css).not.toContain("box-sizing");
    expect(css).not.toContain(".n6k-source");
    expect(css).not.toContain(".sticky");
    expect(css).not.toContain("--sidebar:");
  } finally {
    rmSync(own, { recursive: true, force: true });
  }
}, 60_000);
