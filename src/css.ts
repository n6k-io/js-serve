import path from "node:path";
import { existsSync, readFileSync } from "node:fs";
import { compile } from "@tailwindcss/node";
import { Scanner } from "@tailwindcss/oxide";
import { SRC_DIR } from "./paths";

function projectRoot(file: string): string {
  const start = path.dirname(file);
  for (let dir = start; ; dir = path.dirname(dir)) {
    if (
      existsSync(path.join(dir, "package.json")) ||
      existsSync(path.join(dir, ".git"))
    )
      return dir;
    if (path.dirname(dir) === dir) return start;
  }
}

export async function buildCss(
  mdxPath: string,
  layoutPath: string,
): Promise<string> {
  const base = readFileSync(path.join(SRC_DIR, "globals.css"), "utf8");
  const directives = [SRC_DIR, path.dirname(mdxPath), path.dirname(layoutPath)]
    .map((dir) => `@source ${JSON.stringify(dir)};\n`)
    .join("");
  const css = `${base}\n${directives}`;
  const compiler = await compile(css, { base: SRC_DIR, onDependency() {} });
  const root =
    compiler.root === "none"
      ? []
      : compiler.root === null
        ? [{ base: projectRoot(mdxPath), pattern: "**/*", negated: false }]
        : [{ ...compiler.root, negated: false }];
  const sources = [...root, ...compiler.sources];
  return compiler.build(new Scanner({ sources }).scan());
}
