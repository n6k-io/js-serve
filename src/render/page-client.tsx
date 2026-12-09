import {
  createRoot,
  hydrateRoot,
  type Root as ReactRoot,
} from "react-dom/client";
import { hydrate, type DehydratedState } from "@tanstack/react-query";
import Root from "./root";
import { newQueryClient } from "../data/query-client";
import { serverUrl, viewHeaders } from "./page-origin";
import { PageView, type Layout, type PageJson } from "./page-view";
import {
  CLIENT_DATA,
  CSS_PREFIX,
  EVENTS_PREFIX,
  PAGE_ID,
  PAGE_PREFIX,
  RELOAD_EVENT,
  SSR_STYLE,
  SSR_STYLE_ATTR,
  STATE_ID,
} from "../request";

const RECONNECT_MS = 2000;

async function fetchPage(key: string): Promise<PageJson> {
  const res = await fetch(serverUrl(PAGE_PREFIX + encodeURIComponent(key)), {
    cache: "no-store",
    headers: viewHeaders(),
  });
  if (!res.ok) throw new Error(await res.text());
  const data: PageJson = await res.json();
  return data;
}

async function fetchCss(key: string): Promise<string> {
  const res = await fetch(serverUrl(CSS_PREFIX + encodeURIComponent(key)), {
    cache: "no-store",
    headers: viewHeaders(),
  });
  if (!res.ok) throw new Error(await res.text());
  return res.text();
}

function styleElement(): HTMLStyleElement {
  const found = document.querySelector<HTMLStyleElement>(SSR_STYLE);
  if (found) return found;
  const style = document.createElement("style");
  style.setAttribute(SSR_STYLE_ATTR, "");
  document.head.append(style);
  return style;
}

async function applyCss(key: string): Promise<void> {
  const css = await fetchCss(key);
  styleElement().textContent = css;
}

// Calls onReload for each reload event, and on each reconnect, since events may have been missed.
async function onReloads(key: string, onReload: () => void): Promise<never> {
  const url = serverUrl(EVENTS_PREFIX + encodeURIComponent(key));
  for (let connected = false; ;) {
    try {
      const res = await fetch(url, {
        cache: "no-store",
        headers: viewHeaders(),
      });
      if (!res.ok || !res.body) throw new Error(`${res.status}`);
      if (connected) onReload();
      connected = true;
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffered = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffered += value;
        const events = buffered.split("\n\n");
        buffered = events.pop() ?? "";
        for (const event of events)
          if (event.split("\n").includes(`event: ${RELOAD_EVENT}`)) onReload();
      }
    } catch {
      // Server restart, network drop or a non-OK response: reconnect.
    }
    await new Promise((resolve) => setTimeout(resolve, RECONNECT_MS));
  }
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
// (the MCP panel has no server render). A save re-renders in place, or reloads
// the document when the page's aliases changed.
export async function mount(key: string, Layout: Layout): Promise<void> {
  const client = newQueryClient();
  const state = embedded<DehydratedState>(STATE_ID);
  if (state !== undefined) hydrate(client, state);
  const css = document.querySelector(SSR_STYLE) ? undefined : applyCss(key);
  let data = embedded<PageJson>(PAGE_ID) ?? (await fetchPage(key));
  await css;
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
  const reload = async () => {
    const [next] = await Promise.all([fetchPage(key), applyCss(key)]);
    // Root opens its data connections for the aliases it starts with.
    if (next.aliases.join("\n") === data.aliases.join("\n")) {
      root.render(tree(next));
    } else {
      location.reload();
    }
    data = next;
  };
  void onReloads(key, () => {
    reload().catch(reportError);
  });
}
