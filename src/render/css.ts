import path from "node:path";
import { realpathSync } from "node:fs";
import { compile } from "@tailwindcss/node";
import { Scanner } from "@tailwindcss/oxide";
import { codeOf } from "../errors";
import { RENDER_DIR } from "../paths";

// Vite reports watcher events against real paths.
export function realPath(file: string): string {
  try {
    return realpathSync(file);
  } catch (err) {
    if (codeOf(err) === "ENOENT") return file;
    throw err;
  }
}

const PAGE_CSS = [
  `@import "tailwindcss/theme" layer(theme);`,
  `@import "tailwindcss/utilities" layer(utilities);`,
  `@reference ${JSON.stringify(path.join(RENDER_DIR, "tokens.css"))};`,
].join("\n");

// Root CSS (Vite) covers SRC_DIR; a page adds only what its own folder uses.
async function buildCss(dir: string): Promise<string> {
  const compiler = await compile(PAGE_CSS, {
    base: RENDER_DIR,
    onDependency() {},
  });
  const scanner = new Scanner({
    sources: [{ base: dir, pattern: "**/*", negated: false }],
  });
  return compiler.build(scanner.scan());
}

const built = new Map<string, Promise<string>>();

const dirOf = (mdxPath: string) => realPath(path.dirname(mdxPath));

const under = (dir: string, file: string) => file.startsWith(dir + path.sep);

export function pageCss(mdxPath: string): Promise<string> {
  const dir = dirOf(mdxPath);
  const cached = built.get(dir);
  if (cached) return cached;
  const css = buildCss(dir);
  built.set(dir, css);
  css.catch(() => {
    if (built.get(dir) === css) built.delete(dir);
  });
  return css;
}

export function cssReads(mdxPath: string, file: string): boolean {
  return under(dirOf(mdxPath), file);
}

export function invalidateCss(file: string): void {
  for (const dir of built.keys()) if (under(dir, file)) built.delete(dir);
}
