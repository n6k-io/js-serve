import path from "node:path";
import { mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { parseAttachUrls } from "@n6k.io/build/pipeline";
import { DataArgError, resolveData } from "./data-args";
import { FAVICON, sourceUrl } from "./files-route";
import { PagesError, name } from "./pages";
import { DEFAULT_LAYOUT, PAGES_DIR } from "./paths";
import type { ServedPage, Site } from "./server";
import type { RootProps } from "./vite-plugin";

export type Attach = Record<
  string,
  string | { path: string; catalog?: string }
>;

const FRONTMATTER = /^---\s*\n([\s\S]*?)---\s*\n/;

function listing(pages: string[]): string {
  const items = pages.map(
    (page) => `<li><a href="/${page}/">${Bun.escapeHTML(page)}</a></li>`,
  );
  return `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>n6k-serve</title>${FAVICON}</head>
  <body><ul>${items.join("")}</ul></body>
</html>`;
}

export function withAttach(mdx: string, attach: Attach | undefined): string {
  if (attach === undefined) return mdx;
  const match = FRONTMATTER.exec(mdx);
  const parsed: unknown = match ? Bun.YAML.parse(match[1]!) : {};
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed))
    throw new PagesError("frontmatter must be a mapping");
  if ("attach" in parsed)
    throw new PagesError(
      "pass attach as the argument or in frontmatter, not both",
    );
  const front = Bun.YAML.stringify({ ...parsed, attach }, null, 2);
  const body = match ? mdx.slice(match[0].length) : mdx;
  return `---\n${front.trimEnd()}\n---\n${body}`;
}

const SERVER_URL = /^(?:wss?|n6ks?):\/\//;

// `attach:` may also name local paths for `n6k-serve page`; a stored page has none to resolve.
function checkAttach(content: string): void {
  const match = FRONTMATTER.exec(content);
  if (!match) return;
  const parsed: unknown = Bun.YAML.parse(match[1]!);
  if (typeof parsed !== "object" || parsed === null || !("attach" in parsed))
    return;
  const { attach } = parsed;
  if (typeof attach !== "object" || attach === null)
    throw new PagesError("attach must map alias -> URL or { path, catalog }");
  for (const [alias, value] of Object.entries(attach)) {
    const target: unknown =
      typeof value === "object" && value !== null && "path" in value
        ? value.path
        : value;
    if (typeof target !== "string" || !SERVER_URL.test(target))
      throw new PagesError(
        `attach ${alias}: ${JSON.stringify(target)} is not an n6k(s):// or ws(s):// URL`,
      );
  }
}

function rootPropsOf(file: string, oidc: boolean): RootProps {
  const sources = resolveData(parseAttachUrls(readFileSync(file, "utf8")), []);
  const entries = Object.entries(sources);
  return {
    data: Object.fromEntries(entries.map(([a, s]) => [a, s.url])),
    tokens: Object.fromEntries(entries.map(([a, s]) => [a, s.token])),
    catalogs: Object.fromEntries(entries.map(([a, s]) => [a, s.catalog])),
    ...(oidc && {
      oidc: entries.filter(([, s]) => s.token === "").map(([a]) => a),
    }),
  };
}

// Pages are `<page>.mdx` files in PAGES_DIR; data sources come from their `attach:` frontmatter.
export class PageStore implements Site {
  private readonly entries = new Map<string, ServedPage>();

  constructor(
    private readonly onChange: (key: string) => void,
    private readonly oidc = false,
  ) {
    mkdirSync(PAGES_DIR, { recursive: true });
    for (const file of readdirSync(PAGES_DIR))
      if (file.endsWith(".mdx")) this.load(path.basename(file, ".mdx"));
  }

  resolve: Site["resolve"] = (pathname) => {
    if (pathname === "/")
      return { kind: "html", body: listing([...this.entries.keys()]) };
    const [, page, ...rest] = pathname.split("/");
    const entry = this.entries.get(page);
    if (!entry) return;
    if (rest.length === 0) return { kind: "redirect", to: `${pathname}/` };
    return { kind: "page", page: entry, rest: `/${rest.join("/")}` };
  };

  page: Site["page"] = (key) => this.entries.get(key);

  list(): string[] {
    return [...this.entries.keys()];
  }

  private load(page: string): ServedPage {
    const file = path.join(PAGES_DIR, `${page}.mdx`);
    const served: ServedPage = {
      title: page,
      key: page,
      file,
      layout: DEFAULT_LAYOUT,
      layoutProps: { page, source: sourceUrl(page) },
      rootProps: () => rootPropsOf(file, this.oidc),
    };
    this.entries.set(page, served);
    return served;
  }

  async set(page: string, mdx: string, attach?: Attach): Promise<ServedPage> {
    name(page, "page");
    const content = withAttach(mdx, attach);
    const file = path.join(PAGES_DIR, `${page}.mdx`);
    try {
      checkAttach(content);
      resolveData(parseAttachUrls(content), []);
    } catch (err) {
      if (err instanceof PagesError) throw err;
      if (err instanceof DataArgError) throw new PagesError(err.message);
      if (err instanceof Error) throw new PagesError(`attach: ${err.message}`);
      throw err;
    }
    const existed = this.entries.has(page);
    await Bun.write(file, content);
    const served = this.entries.get(page) ?? this.load(page);
    if (existed) this.onChange(page);
    return served;
  }

  remove(page: string): void {
    if (!this.entries.delete(page)) throw new PagesError(`no page ${page}`);
    rmSync(path.join(PAGES_DIR, `${page}.mdx`), { force: true });
    this.onChange(page);
  }
}
