import path from "node:path";
import { readFileSync } from "node:fs";
import { SRC_DIR } from "../paths";

const EXAMPLE = readFileSync(
  path.join(SRC_DIR, "mcp", "page-guide.mdx"),
  "utf8",
);

export const PAGE_GUIDE = `How to write a readable page. The comments in this example are the rules.

\`\`\`mdx
${EXAMPLE}\`\`\`
`;
