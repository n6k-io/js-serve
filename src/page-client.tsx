import {
  createRoot,
  hydrateRoot,
  type Root as ReactRoot,
} from "react-dom/client";
import { hydrate, type DehydratedState } from "@tanstack/react-query";
import type { ViteHotContext } from "vite/types/hot.js";
import Root from "./root";
import { newQueryClient } from "./query-client";
import { serverUrl, viewHeaders } from "./page-origin";
import { PageView, type Layout, type PageJson } from "./page-view";
import {
  CLIENT_DATA,
  PAGE_ID,
  PAGE_PREFIX,
  RELOAD_EVENT,
  STATE_ID,
} from "./request";

async function fetchPage(key: string): Promise<PageJson> {
  const res = await fetch(serverUrl(PAGE_PREFIX + encodeURIComponent(key)), {
    cache: "no-store",
    headers: viewHeaders(),
  });
  if (!res.ok) throw new Error(await res.text());
  const data: PageJson = await res.json();
  return data;
}

function embedded<T>(id: string): T | undefined {
  const text = document.querySelector(`#${id}`)?.textContent;
  if (!text) return undefined;
  const value: T = JSON.parse(text);
  return value;
}

const onRecoverableError = (error: unknown) => {
  if (!(error instanceof Error && error.message.includes(CLIENT_DATA)))
    reportError(error);
};

// Renders the page from the server render's embedded data, or fetches it
// (the MCP panel has no server render); a save of the page re-renders it in place.
export async function mount(
  key: string,
  Layout: Layout,
  hot: ViteHotContext | undefined,
): Promise<void> {
  const client = newQueryClient();
  const state = embedded<DehydratedState>(STATE_ID);
  if (state !== undefined) hydrate(client, state);
  let data = embedded<PageJson>(PAGE_ID) ?? (await fetchPage(key));
  const tree = (page: PageJson) => (
    <Root page={key} aliases={page.aliases} client={client}>
      <PageView data={page} Layout={Layout} />
    </Root>
  );
  const container = document.querySelector("#root");
  if (!container) throw new Error("n6k: no #root");
  let root: ReactRoot;
  if (container.hasChildNodes())
    root = hydrateRoot(container, tree(data), { onRecoverableError });
  else {
    root = createRoot(container);
    root.render(tree(data));
  }
  hot?.on(RELOAD_EVENT, async (changed: string) => {
    if (changed !== key) return;
    const next = await fetchPage(key);
    // Root opens its data connections for the aliases it starts with.
    if (next.aliases.join("\n") === data.aliases.join("\n")) {
      root.render(tree(next));
    } else {
      location.reload();
    }
    data = next;
  });
}
