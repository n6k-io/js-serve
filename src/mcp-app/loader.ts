import { App } from "@modelcontextprotocol/ext-apps";
import type { Render } from "./panel";

const app = new App({ name: "n6k-serve", version: "1" });
const root = document.querySelector("#root")!;

function isRender(value: unknown): value is Render {
  return (
    typeof value === "object" &&
    value !== null &&
    "html" in value &&
    "module" in value
  );
}

function fail(message: string): void {
  root.textContent = message;
}

app.ontoolresult = async (result) => {
  const content: unknown = result.structuredContent;
  const page =
    typeof content === "object" && content !== null && "page" in content
      ? content.page
      : undefined;
  if (typeof page !== "string") return fail("n6k: no page in tool result");
  window.__n6k = { app, page };
  const reply = await app.callServerTool({
    name: "get_render",
    arguments: { page },
  });
  if (reply.isError) {
    const text = reply.content.find((c) => c.type === "text");
    return fail(text?.type === "text" ? text.text : "n6k: get_render failed");
  }
  const render = reply.structuredContent;
  if (!isRender(render)) return fail("n6k: get_render returned no render");
  window.__n6k.render = render;
  const style = document.createElement("style");
  style.textContent = render.css;
  document.head.append(style);
  root.innerHTML = render.html;
  const script = document.createElement("script");
  script.type = "module";
  script.textContent = render.module;
  document.body.append(script);
};

void app.connect();
