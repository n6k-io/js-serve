import path from "node:path";
import { build, type Plugin, type Rollup } from "vite";
import react from "@vitejs/plugin-react";
import { SERVE_ROOT, SRC_DIR, BARE_LAYOUT } from "../paths";
import { renderPage } from "../ssr";
import type { PageServer, ServedPage } from "../server";
import { n6kServePlugins, type PageSource } from "../vite-plugin";
import { encodeValue, type QueryReply, type Render } from "./panel";
import { stderrLogger } from "../vite-log";

const ENTRY = "\0n6k-panel-entry";
const ROOT = path.join(SRC_DIR, "root.tsx");
const PANEL_ROOT = path.join(SRC_DIR, "mcp-app", "panel-root.tsx");
const MOUNT = path.join(SRC_DIR, "mcp-app", "mount.tsx");
const LOADER = path.join(SRC_DIR, "mcp-app", "loader.ts");
const MAX_REPLY = 1_500_000;

function panelEntry(file: string): Plugin {
  return {
    name: "n6k-panel-entry",
    resolveId: (source) => (source === ENTRY ? ENTRY : undefined),
    load: (id) =>
      id === ENTRY
        ? `import Page from ${JSON.stringify(file)};
import { mount } from ${JSON.stringify(MOUNT)};
mount(Page);
`
        : undefined,
  };
}

const NO_DUCKDB = "\0n6k-panel-no-duckdb";

// The panel has no browser DuckDB: src/root.tsx becomes panel-root.tsx, and
// @n6k.io/runtime's own root (bundled via its index, never rendered) gets an empty wasm bundle.
function panelRoot(): Plugin {
  return {
    name: "n6k-panel-root",
    enforce: "pre",
    load: (id) =>
      id === NO_DUCKDB
        ? "export const duckdbBundle = { mainModule: '', mainWorker: null, pthreadWorker: null };"
        : undefined,
    async resolveId(source, importer, options) {
      if (source === "virtual:n6k-duckdb-bundle") return NO_DUCKDB;
      if (!/root(\.tsx)?$/.test(source)) return;
      const resolved = await this.resolve(source, importer, {
        ...options,
        skipSelf: true,
      });
      return resolved?.id === ROOT ? PANEL_ROOT : undefined;
    },
  };
}

// One self-contained ES module: the panel blocks module imports from blob: and remote URLs.
async function buildModule(
  page: PageSource,
  pages: (key: string) => PageSource | undefined,
): Promise<{ code: string; css: string }> {
  const out = await build({
    root: SERVE_ROOT,
    configFile: false,
    envDir: false,
    publicDir: false,
    logLevel: "warn",
    customLogger: stderrLogger(),
    mode: "production",
    plugins: [
      panelRoot(),
      panelEntry(page.file),
      ...n6kServePlugins(pages),
      react({ include: /\.(mdx|[jt]sx?)$/ }),
    ],
    resolve: { dedupe: ["react", "react-dom"] },
    build: {
      write: false,
      minify: true,
      modulePreload: false,
      cssCodeSplit: false,
      assetsInlineLimit: Number.MAX_SAFE_INTEGER,
      rolldownOptions: {
        input: ENTRY,
        output: { format: "es", codeSplitting: false },
      },
    },
  });
  const outputs = Array.isArray(out) ? out : [out];
  const files = outputs.flatMap((o) => ("output" in o ? o.output : []));
  const chunk = files.find(
    (f): f is Rollup.OutputChunk => f.type === "chunk" && f.isEntry,
  );
  if (!chunk) throw new Error(`panel build ${page.file}: no entry chunk`);
  const css = files
    .filter(
      (f): f is Rollup.OutputAsset =>
        f.type === "asset" && f.fileName.endsWith(".css"),
    )
    .map((f) => String(f.source))
    .join("\n");
  return { code: chunk.code, css };
}

let loader: Promise<string> | undefined;

export function loaderHtml(): Promise<string> {
  return (loader ??= (async () => {
    const result = await Bun.build({
      entrypoints: [LOADER],
      target: "browser",
      format: "esm",
      minify: true,
    });
    if (!result.success)
      throw new AggregateError(result.logs, "panel loader build failed");
    const built = await result.outputs[0]!.text();
    const js = built.replaceAll("</script", String.raw`<\/script`);
    return `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1" /></head>
  <body><div id="root"></div><script type="module">${js}</script></body>
</html>`;
  })().catch((err: unknown) => {
    loader = undefined;
    throw err;
  }));
}

export class Panel {
  private readonly modules = new Map<
    string,
    Promise<{ code: string; css: string }>
  >();
  private readonly cursors = new Map<
    string,
    { page: string; fields: QueryReply["fields"]; rows: string[] }
  >();
  private nextCursor = 0;

  constructor(
    private readonly server: PageServer,
    private readonly pages: (key: string) => ServedPage | undefined,
  ) {}

  invalidate(key: string): void {
    this.modules.delete(key);
  }

  private module(page: ServedPage): Promise<{ code: string; css: string }> {
    let built = this.modules.get(page.key);
    if (!built) {
      built = buildModule(page, this.pages);
      built.catch(() => this.modules.delete(page.key));
      this.modules.set(page.key, built);
    }
    return built;
  }

  async render(page: ServedPage): Promise<Render> {
    const bare = { ...page, layout: BARE_LAYOUT };
    const lookup = await this.server.data?.engineFor(page.rootProps());
    const [rendered, module] = await Promise.all([
      renderPage(this.server.vite, bare, "", lookup?.engine),
      this.module(page),
    ]);
    return {
      html: rendered.markup,
      css: [rendered.css, module.css].join("\n"),
      state:
        rendered.state === undefined ? undefined : JSON.parse(rendered.state),
      aliases: Object.keys(page.rootProps().data),
      module: module.code,
    };
  }

  async query(page: ServedPage, sql: string, cursor?: string): Promise<string> {
    if (cursor !== undefined) {
      const held = this.cursors.get(cursor);
      if (!held) throw new Error(`no cursor ${cursor}`);
      this.cursors.delete(cursor);
      return this.reply(page.key, held.fields, held.rows);
    }
    for (const [id, held] of this.cursors)
      if (held.page === page.key) this.cursors.delete(id);
    const lookup = await this.server.data?.engineFor(page.rootProps());
    if (!lookup?.engine)
      throw new Error(lookup?.skipped ?? `${page.key}: no data sources`);
    const conn = await lookup.engine.connect();
    try {
      const result = await conn.query(sql);
      const fields = result.schema.fields.map(({ name, type }) => ({
        name,
        type: { typeId: type.typeId, scale: type.scale },
      }));
      const records = result.toArray();
      const rows = records.map((r) => JSON.stringify(encodeValue(r.toJSON())));
      return this.reply(page.key, fields, rows);
    } finally {
      await conn.close();
    }
  }

  // Rows are pre-encoded so a reply can be cut by size; the rest waits under a cursor.
  private reply(
    page: string,
    fields: QueryReply["fields"],
    rows: string[],
  ): string {
    let size = 0;
    let n = 0;
    while (n < rows.length && (n === 0 || size + rows[n]!.length < MAX_REPLY)) {
      size += rows[n]!.length + 1;
      n++;
    }
    let next: string | undefined;
    if (n < rows.length) {
      next = String(this.nextCursor++);
      this.cursors.set(next, { page, fields, rows: rows.slice(n) });
    }
    const head = JSON.stringify({ fields, next });
    return `${head.slice(0, -1)},"rows":[${rows.slice(0, n).join(",")}]}`;
  }
}
