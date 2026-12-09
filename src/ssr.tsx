import path from "node:path";
import { renderToReadableStream } from "react-dom/server";
import { isRunnableDevEnvironment, type ViteDevServer } from "vite";
import { dehydrate, type Query, type QueryClient } from "@tanstack/react-query";
import type { Connect } from "@n6k.io/ui/duckdb";
import { SUSPENSE_READ_KIND } from "@n6k.io/ui/lib/duckdb/query-keys";
import { pageCss } from "./css";
import { FAVICON } from "./files-route";
import { SRC_DIR } from "./paths";
import { escapeHtml } from "./sign-in";
import { newQueryClient } from "./query-client";
import { pageData } from "./page-data";
import type { Layout as PageLayout, PageView } from "./page-view";
import {
  CLIENT_DATA,
  PAGE_ID,
  SSR_STYLE_ATTR,
  STATE_ID,
  SUMMARY_ID,
  type ServerRender,
} from "./request";
import { DATA_TIMEOUT_MS, type Engine, type ServerData } from "./server-data";
import type Root from "./root";
import { entryUrl, type PageSource } from "./vite-plugin";
import { messageOf } from "./errors";
import { CHECK_WAIT_MS } from "./render-report";

const ROOT_DIV = `<div id="root"></div>`;

export function shell(page: PageSource & { title: string }): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(page.title)}</title>
    ${FAVICON}
  </head>
  <body>
    ${ROOT_DIV}
    <script type="module" src="${entryUrl(page.key)}"></script>
  </body>
</html>`;
}

type Rendered = {
  markup: string;
  // The page as data, embedded for the client to hydrate from.
  page: string;
  css: string;
  state?: string;
  reads: number;
  failedReads: number;
  pendingReads: number;
  queryErrors: QueryError[];
  // Set when every part settled before the wait ran out.
  settledMs?: number;
};

export type RenderError = {
  part?: string;
  message: string;
  stack?: string;
  componentStack?: string;
};

export type QueryError = { sql: string; message: string };

export type RenderCheck = {
  // Why the page's data sources are missing, one line each.
  sources: string[];
  errors: RenderError[];
  queryErrors: QueryError[];
  // One part name per render task still waiting on data.
  pending: string[];
  hasData: boolean;
  waitMs: number;
  settledMs?: number;
};

type Collected = { errors: RenderError[]; pending: string[] };

// Without server data: never settles, so data boundaries suspend until the abort hands them to the client.
// A rejection would instead render as an error row in the markup.
const pending: Connect = () => new Promise(() => {});

// Reads that failed on the server are left for the client to retry rather than hydrated as errors.
// `data.error` is @n6k.io/ui's SuspenseReadResult.error: read errors are returned as data, not thrown.
function readError(query: Query): string | undefined {
  const data: unknown = query.state.data;
  return typeof data === "object" &&
    data !== null &&
    "error" in data &&
    typeof data.error === "string" &&
    data.error !== ""
    ? data.error
    : undefined;
}

function succeeded(query: Query): boolean {
  return query.state.status === "success" && readError(query) === undefined;
}

function countReads(client: QueryClient): {
  reads: number;
  failedReads: number;
  pendingReads: number;
  queryErrors: QueryError[];
} {
  const all = client
    .getQueryCache()
    .findAll({ queryKey: [SUSPENSE_READ_KIND] });
  const reads = all.filter((q) => q.state.status === "success");
  const ok = reads.filter((q) => succeeded(q)).length;
  return {
    reads: ok,
    failedReads: reads.length - ok,
    pendingReads: all.filter((q) => q.state.status === "pending").length,
    queryErrors: reads.flatMap((q) => {
      const error = readError(q);
      const sql = q.queryKey[1];
      return error && typeof sql === "string" ? [{ sql, message: error }] : [];
    }),
  };
}

// The innermost page component in React's component stack, `at Bounded(Metric) (…)`, else its innermost component.
function partOf(stack: string | null | undefined): string | undefined {
  return (
    /^\s*at Bounded\((\w+)\)/m.exec(stack ?? "")?.[1] ??
    /^\s*at (\w+)/m.exec(stack ?? "")?.[1]
  );
}

const json = (value: unknown) =>
  JSON.stringify(value).replaceAll("<", String.raw`\u003c`);

function serialize(state: unknown): string | undefined {
  try {
    return json(state);
  } catch (err) {
    console.error(
      `ssr: query cache not embedded, the client will refetch: ${String(err)}`,
    );
    return undefined;
  }
}

async function renderPage(
  vite: ViteDevServer,
  page: PageSource,
  search: string,
  engine: Engine | undefined,
  waitMs = DATA_TIMEOUT_MS,
  // Gets each render error, also when the whole render then fails, and each part the abort cut off.
  collected?: Collected,
): Promise<Rendered> {
  const env = vite.environments.ssr;
  if (!isRunnableDevEnvironment(env))
    throw new Error("vite: the ssr environment cannot run modules");
  const [root, layout, view, css, parsed] = await Promise.all([
    env.runner.import(path.join(SRC_DIR, "root.tsx")),
    env.runner.import(page.layout),
    env.runner.import(path.join(SRC_DIR, "page-view.tsx")),
    pageCss(page.file, page.layout),
    pageData(page),
  ]);
  const RootView: typeof Root = root.default;
  const Layout: PageLayout = layout.default;
  const View: typeof PageView = view.PageView;
  const client = newQueryClient();
  const abort = new AbortController();
  const started = performance.now();
  const stream = await renderToReadableStream(
    <RootView
      page={page.key}
      aliases={parsed.data.aliases}
      client={client}
      server={engine ?? { connect: pending }}
      search={search}
    >
      <View data={parsed.data} Layout={Layout} />
    </RootView>,
    {
      signal: abort.signal,
      onError: (err, info) => {
        const part = partOf(info?.componentStack);
        if (abort.signal.aborted) {
          collected?.pending.push(part ?? "page");
          return;
        }
        console.error(`ssr ${page.file}:`, err);
        collected?.errors.push({
          part,
          message: messageOf(err),
          stack: err instanceof Error ? err.stack : undefined,
          componentStack: info?.componentStack ?? undefined,
        });
      },
    },
  );
  let settledMs: number | undefined;
  if (engine) {
    let timer: Timer | undefined;
    await Promise.race([
      stream.allReady.then(() => {
        settledMs = Math.round(performance.now() - started);
      }),
      new Promise((r) => (timer = setTimeout(r, waitMs))),
    ]);
    clearTimeout(timer);
  }
  abort.abort(new Error(CLIENT_DATA));
  const markup = await new Response(stream).text();
  const state = engine
    ? serialize(dehydrate(client, { shouldDehydrateQuery: succeeded }))
    : undefined;
  return {
    markup,
    page: json(parsed.data),
    css,
    state,
    settledMs,
    ...countReads(client),
  };
}

// A render of the page given waitMs of data, and what it found.
export async function checkRender(
  vite: ViteDevServer,
  page: PageSource,
  data: ServerData,
  waitMs = CHECK_WAIT_MS,
): Promise<RenderCheck> {
  const check: RenderCheck = {
    sources: [],
    errors: [],
    queryErrors: [],
    pending: [],
    hasData: false,
    waitMs,
  };
  try {
    const { engine, failures, skipped } = await data.engineFor(
      page.key,
      page.dataSources(),
    );
    check.hasData = engine !== undefined;
    if (skipped) check.sources.push(`no server data: ${skipped}`);
    for (const [alias, message] of Object.entries(failures))
      check.sources.push(`no data for ${alias}: ${message}`);
    const rendered = await renderPage(vite, page, "", engine, waitMs, check);
    check.queryErrors = rendered.queryErrors;
    check.settledMs = rendered.settledMs;
  } catch (err) {
    if (check.errors.length === 0)
      check.errors.push({
        message: messageOf(err),
        stack: err instanceof Error ? err.stack : undefined,
      });
  }
  return check;
}

const script = (id: string, body: string) =>
  `<script type="application/json" id="${id}">${body}</script>`;

// Fills the shell after transformIndexHtml, so Vite never rewrites URLs inside the rendered markup.
// A failed render serves the shell with only the summary added, rendered by the client alone.
export async function withServerRender(
  vite: ViteDevServer,
  { page, search }: { page: PageSource; search: string },
  shell: string,
  data: ServerData,
): Promise<string> {
  const started = performance.now();
  const summary: ServerRender = {
    ms: 0,
    reads: 0,
    failedReads: 0,
    failures: {},
  };
  let rendered: Rendered | undefined;
  try {
    const { engine, failures, skipped } = await data.engineFor(
      page.key,
      page.dataSources(),
    );
    Object.assign(summary, { failures, skipped });
    rendered = await renderPage(vite, page, search, engine);
    summary.reads = rendered.reads;
    summary.failedReads = rendered.failedReads;
  } catch (err) {
    const detail = err instanceof Error ? (err.stack ?? err.message) : err;
    console.error(`ssr ${page.file}: ${String(detail)}`);
    summary.error = messageOf(err);
  }
  summary.ms = Math.round(performance.now() - started);
  const info = script(SUMMARY_ID, json(summary));
  if (!rendered) return shell.replace(ROOT_DIV, () => `${ROOT_DIV}${info}`);
  const { markup, state, page: pageJson } = rendered;
  const css = rendered.css.replaceAll("</style", String.raw`<\/style`);
  return shell
    .replace("</head>", () => `<style ${SSR_STYLE_ATTR}>${css}</style></head>`)
    .replace(
      ROOT_DIV,
      () =>
        `<div id="root">${markup}</div>${script(PAGE_ID, pageJson)}${state ? script(STATE_ID, state) : ""}${info}`,
    );
}
