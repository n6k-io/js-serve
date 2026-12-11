import path from "node:path";
import { readFileSync } from "node:fs";
import { SRC_DIR } from "../paths";
import { searchComponents } from "./component-docs";

const EXAMPLE = readFileSync(
  path.join(SRC_DIR, "mcp", "page-guide.mdx"),
  "utf8",
);

const HEADINGS: Record<string, string> = {
  control:
    "Control components: interactive inputs that set a variable for queries (::Name[var]{...})",
};

function lists(): string {
  const groups = Map.groupBy(searchComponents(), (c) => c.category);
  return [...groups]
    .toSorted(([a], [b]) => Number(a === "control") - Number(b === "control"))
    .map(
      ([category, items]) =>
        `${HEADINGS[category] ?? `${category[0]!.toUpperCase()}${category.slice(1)} components`}\n` +
        items.map((c) => `- ${c.name}: ${c.summary}\n`).join(""),
    )
    .join("\n");
}

export const PAGE_GUIDE = `How to write a readable page. The comments in this example are the rules.

You should call describe_components for full documentation and props before you use a component.

${lists()}
\`\`\`mdx
${EXAMPLE}\`\`\`
`;
