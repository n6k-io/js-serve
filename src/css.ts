import path from "node:path";
import { readFileSync } from "node:fs";
import { compile } from "@tailwindcss/node";
import { Scanner } from "@tailwindcss/oxide";
import { SERVE_ROOT, SRC_DIR } from "./paths";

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
        ? [{ base: SERVE_ROOT, pattern: "**/*", negated: false }]
        : [{ ...compiler.root, negated: false }];
  const sources = [...root, ...compiler.sources];
  return compiler.build(new Scanner({ sources }).scan());
}
