import { findFontFile } from "@n6k.io/build/pipeline";
import { SERVE_NODE_MODULES } from "../paths";

export function findFont(name: string): string | undefined {
  return SERVE_NODE_MODULES.map((dir) => findFontFile(dir, name)).find(Boolean);
}
