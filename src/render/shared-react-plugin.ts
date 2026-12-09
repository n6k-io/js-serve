import path from "node:path";
import type { Plugin } from "vite";
import { RENDER_DIR } from "../paths";

const PREFIX = "\0n6k-shared-react:";
const SPECIFIERS = new Set([
  "react",
  "react-dom",
  "react-dom/client",
  "react/jsx-runtime",
]);
const PROVIDER = path.join(RENDER_DIR, "react-global.ts");
// React's own modules import each other; they stay real so the provider bundles a whole React.
const REACT_PACKAGE = /[/\\]node_modules[/\\](react|react-dom|scheduler)[/\\]/;

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

// Every importer but the provider gets React from REACT_GLOBAL, set by the panel
// loader or by the client's react entry before the page client runs.
export function sharedReact(): Plugin {
  return {
    name: "n6k-shared-react",
    enforce: "pre",
    resolveId(source, importer) {
      if (!SPECIFIERS.has(source)) return;
      if (importer === PROVIDER || (importer && REACT_PACKAGE.test(importer)))
        return;
      return PREFIX + source;
    },
    async load(id) {
      if (!id.startsWith(PREFIX)) return;
      const { REACT_GLOBAL } = await import("./react-global");
      const source = id.slice(PREFIX.length);
      const real: Record<string, unknown> = await import(source);
      const names = Object.keys(real).filter(
        (n) => n !== "default" && IDENTIFIER.test(n),
      );
      return `const m = globalThis[${JSON.stringify(REACT_GLOBAL)}][${JSON.stringify(source)}];
export default m.default ?? m;
export const { ${names.join(", ")} } = m;
`;
    },
  };
}
