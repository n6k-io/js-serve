import path from "node:path";
import { readFileSync, realpathSync } from "node:fs";
import { compile } from "@tailwindcss/node";
import { Scanner } from "@tailwindcss/oxide";
import { codeOf } from "../errors";
import { RENDER_DIR, SERVE_ROOT, SRC_DIR } from "../paths";

// Vite reports watcher events against real paths.
export function realPath(file: string): string {
  try {
    return realpathSync(file);
  } catch (err) {
    if (codeOf(err) === "ENOENT") return file;
    throw err;
  }
}

type Built = { css: string; dirs: string[] };

async function buildCss(mdxPath: string, layoutPath: string): Promise<Built> {
  const base = readFileSync(path.join(RENDER_DIR, "globals.css"), "utf8");
  const sourceDirs = [SRC_DIR, path.dirname(mdxPath), path.dirname(layoutPath)];
  const directives = sourceDirs
    .map((dir) => `@source ${JSON.stringify(dir)};\n`)
    .join("");
  const css = `${base}\n${directives}`;
  const compiler = await compile(css, { base: SRC_DIR, onDependency() {} });
  const root =
    compiler.root === "none"
      ? []
      : compiler.root === null
        ? [{ base: SERVE_ROOT, pattern: "**/*", negated: false }]
        : [{ ...compiler.root, negated: false }];
  const sources = [...root, ...compiler.sources];
  return {
    css: compiler.build(new Scanner({ sources }).scan()),
    dirs: [...root.map((r) => r.base), ...sourceDirs].map((dir) =>
      realPath(dir),
    ),
  };
}

type Entry = { css?: Promise<string>; dirs?: string[] };

const entries = new Map<string, Entry>();

const entryKey = (mdxPath: string, layoutPath: string) =>
  `${mdxPath}\0${layoutPath}`;

const reads = (entry: Entry | undefined, file: string) =>
  !entry?.dirs || entry.dirs.some((dir) => file.startsWith(dir + path.sep));

export function pageCss(mdxPath: string, layoutPath: string): Promise<string> {
  const key = entryKey(mdxPath, layoutPath);
  let entry = entries.get(key);
  if (!entry) entries.set(key, (entry = {}));
  if (entry.css) return entry.css;
  const target = entry;
  const css = buildCss(mdxPath, layoutPath).then(({ css, dirs }) => {
    target.dirs = dirs;
    return css;
  });
  target.css = css;
  css.catch(() => {
    if (target.css === css) target.css = undefined;
  });
  return css;
}

// True when file is under a directory the page's CSS scans; true while that is not yet known.
export function cssReads(
  mdxPath: string,
  layoutPath: string,
  file: string,
): boolean {
  return reads(entries.get(entryKey(mdxPath, layoutPath)), file);
}

export function invalidateCss(file: string): void {
  for (const entry of entries.values())
    if (reads(entry, file)) entry.css = undefined;
}
