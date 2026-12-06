import path from "node:path";
import type { ComponentType, ReactNode } from "react";
import { renderToReadableStream } from "react-dom/server";
import type { ViteDevServer } from "vite";
import type { Connect } from "@n6k.io/ui/duckdb";
import { buildCss } from "./css";
import { SRC_DIR } from "./paths";
import { newQueryClient } from "./query-client";
import { CLIENT_DATA } from "./request";
import type Root from "./root";
import {
  SSR_STYLE_ATTR,
  type LayoutProps,
  type PageSource,
} from "./vite-plugin";

export const ROOT_DIV = `<div id="root"></div>`;

type Rendered = { markup: string; css: string };

// Never settles, so data boundaries suspend until the abort hands them to the client.
// A rejection would instead render as an error row in the markup.
const pending: Connect = () => new Promise(() => {});

async function renderPage(
  vite: ViteDevServer,
  page: PageSource,
  search: string,
): Promise<Rendered> {
  const [root, layout, mdx, css] = await Promise.all([
    vite.ssrLoadModule(path.join(SRC_DIR, "root.tsx")),
    vite.ssrLoadModule(page.layout),
    vite.ssrLoadModule(page.file),
    buildCss(page.file, page.layout),
  ]);
  const RootView: typeof Root = root.default;
  const Layout: ComponentType<LayoutProps & { children: ReactNode }> =
    layout.default;
  const Page: ComponentType = mdx.default;
  const abort = new AbortController();
  const stream = await renderToReadableStream(
    <RootView
      {...page.rootProps()}
      client={newQueryClient()}
      server={{ connect: pending }}
      search={search}
    >
      <Layout {...page.layoutProps}>
        <Page />
      </Layout>
    </RootView>,
    { signal: abort.signal, onError: () => {} },
  );
  abort.abort(new Error(CLIENT_DATA));
  return { markup: await new Response(stream).text(), css };
}

// Fills the shell after transformIndexHtml, so Vite never rewrites URLs inside the rendered markup.
// A failed render serves the shell as is, rendered by the client alone.
export async function withServerRender(
  vite: ViteDevServer,
  page: PageSource,
  search: string,
  shell: string,
): Promise<string> {
  let rendered: Rendered;
  try {
    rendered = await renderPage(vite, page, search);
  } catch (err) {
    const detail = err instanceof Error ? (err.stack ?? err.message) : err;
    console.error(`ssr ${page.file}: ${String(detail)}`);
    return shell;
  }
  const css = rendered.css.replaceAll("</style", String.raw`<\/style`);
  return shell
    .replace("</head>", () => `<style ${SSR_STYLE_ATTR}>${css}</style></head>`)
    .replace(ROOT_DIV, () => `<div id="root">${rendered.markup}</div>`);
}
