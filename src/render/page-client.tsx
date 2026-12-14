/// <reference types="vite/client" />
import { Component, type ReactNode } from "react";
import rootCssUrl from "./globals.css?url";
import {
  createRoot,
  hydrateRoot,
  type Root as ReactRoot,
} from "react-dom/client";
import { hydrate, type DehydratedState } from "@tanstack/react-query";
import Root, { pageDuckDB } from "./root";
import { PanelMessage } from "./panel-message";
import { panelHost } from "../mcp/app/panel-host";
import { ReloadContext } from "./reload-context";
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

// Absolute: the MCP panel runs on another origin.
const ROOT_CSS_HREF = new URL(rootCssUrl, import.meta.url);

// The page's HTML or the panel's loader may have linked it already.
function findRootCss(): HTMLLinkElement | undefined {
  return [
    ...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'),
  ].find((link) => {
    const url = new URL(link.href);
    return (
      url.origin === ROOT_CSS_HREF.origin &&
      url.pathname === ROOT_CSS_HREF.pathname
    );
  });
}

function linkRootCss(): void {
  if (findRootCss()) return;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = ROOT_CSS_HREF.href;
  document.head.append(link);
}

// Vite serves the root CSS unbundled in dev; an update may have changed what it scans.
import.meta.hot?.on("vite:afterUpdate", () => {
  const link = findRootCss();
  if (!link) return;
  const url = new URL(link.href);
  url.searchParams.set("t", String(Date.now()));
  link.href = url.href;
});

async function applyCss(key: string): Promise<void> {
  const css = await fetchCss(key);
  styleElement().textContent = css;
}

// Calls onReload for each reload event, and on each reconnect, since events may have been missed.
async function onReloads(
  key: string,
  onReload: () => void,
  signal: AbortSignal,
): Promise<void> {
  const url = serverUrl(EVENTS_PREFIX + encodeURIComponent(key));
  for (let connected = false; !signal.aborted;) {
    try {
      const res = await fetch(url, {
        cache: "no-store",
        headers: viewHeaders(),
        signal,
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

type BoundaryProps = {
  version: number;
  // Called once the render it was passed with is committed.
  onCommit?: () => void;
  children: ReactNode;
};

// Renders the styled error in place of a page whose Root, Layout or view throws.
// A new `version` (the next save) renders the page again. Adds no element, so
// the server render's useId values still match on hydration.
class PageBoundary extends Component<
  BoundaryProps,
  { error?: Error; version: number }
> {
  override state: { error?: Error; version: number } = {
    version: this.props.version,
  };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  static getDerivedStateFromProps(
    props: { version: number },
    state: { version: number },
  ) {
    return props.version === state.version
      ? null
      : { error: undefined, version: props.version };
  }

  override componentDidMount() {
    this.props.onCommit?.();
  }

  override componentDidUpdate() {
    this.props.onCommit?.();
  }

  override render() {
    const { error } = this.state;
    return error ? (
      <PanelMessage detail={error.message} />
    ) : (
      this.props.children
    );
  }
}

// The panel keeps one React root across the pages it shows.
let panelMount: { root: ReactRoot; stop: AbortController } | undefined;

// Renders the page from the server render's embedded data, or fetches it
// (the MCP panel has no server render), and resolves once it is committed. A
// save re-renders in place; when the page's sources changed the browser
// reloads the document and the panel remounts Root.
export async function mount(key: string, Layout: Layout): Promise<void> {
  const panel = panelHost() !== undefined;
  let client = newQueryClient();
  const state = embedded<DehydratedState>(STATE_ID);
  if (state !== undefined) hydrate(client, state);
  linkRootCss();
  const css = document.querySelector(SSR_STYLE) ? undefined : applyCss(key);
  let data = embedded<PageJson>(PAGE_ID) ?? (await fetchPage(key));
  await css;
  const container = document.querySelector("#root");
  if (!container) throw new Error("n6k: no #root");
  const hydrating = !panel && container.hasChildNodes();
  const db = hydrating ? pageDuckDB(key, data.sources) : undefined;
  await db?.open();
  let version = 0;
  const reloadFromMenu = panel
    ? async () => {
        await reload();
        await client.invalidateQueries();
      }
    : undefined;
  const tree = (page: PageJson, onCommit?: () => void) => (
    <PageBoundary version={version} onCommit={onCommit}>
      <ReloadContext value={reloadFromMenu}>
        <Root
          // Root opens its data connections for the sources it starts with.
          key={[key, JSON.stringify(page.sources)].join("\n")}
          page={key}
          sources={page.sources}
          client={client}
          db={db}
        >
          <PageView data={page} Layout={Layout} />
        </Root>
      </ReloadContext>
    </PageBoundary>
  );
  const stop = new AbortController();
  let root: ReactRoot;
  await new Promise<void>((committed) => {
    if (panel) {
      panelMount?.stop.abort();
      root = panelMount?.root ?? createRoot(container);
      panelMount = { root, stop };
      root.render(tree(data, committed));
    } else if (hydrating) {
      root = hydrateRoot(container, tree(data, committed), {
        onRecoverableError,
      });
    } else {
      root = createRoot(container);
      root.render(tree(data, committed));
    }
  });
  const reload = async () => {
    const [next] = await Promise.all([fetchPage(key), applyCss(key)]);
    if (stop.signal.aborted) return;
    if (JSON.stringify(next.sources) !== JSON.stringify(data.sources)) {
      if (!panel) return location.reload();
      client = newQueryClient();
    }
    version++;
    data = next;
    root.render(tree(next));
  };
  void onReloads(
    key,
    () => {
      reload().catch(reportError);
    },
    stop.signal,
  );
}
