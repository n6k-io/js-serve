import { App } from "@modelcontextprotocol/ext-apps";
import { PANEL_FLAG } from "./panel-flag";

const app = new App(
  { name: "n6k-serve", version: "1" },
  { availableDisplayModes: ["inline", "fullscreen"] },
);

function fail(message: string): void {
  const root = document.querySelector("#root");
  if (root) root.textContent = message;
}

function modulesOf(content: unknown): string[] | undefined {
  if (typeof content !== "object" || content === null) return undefined;
  if (!("modules" in content) || !Array.isArray(content.modules))
    return undefined;
  return content.modules.filter((m): m is string => typeof m === "string");
}

app.ontoolresult = async (result) => {
  const modules = modulesOf(result.structuredContent);
  if (!modules?.length) return fail("n6k: no page in tool result");
  Object.assign(globalThis, { [PANEL_FLAG]: true });
  try {
    for (const url of modules) await import(/* @vite-ignore */ url);
  } catch (err) {
    fail(`n6k: ${err instanceof Error ? err.message : String(err)}`);
  }
};

void app.connect();
