import path from "node:path";
import { mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { FAVICON, sourceUrl } from "./files-route";
import { PagesError, name } from "./pages";
import { DEFAULT_LAYOUT, PAGES_DIR } from "./paths";
import type { ServedPage, Site } from "./server";
import type { RootProps } from "./vite-plugin";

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

function frontmatter(content: string): Record<string, unknown> {
  const match = FRONTMATTER.exec(content);
  if (!match) return {};
  const parsed: unknown = Bun.YAML.parse(match[1]!);
  return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
    ? { ...parsed }
    : {};
}

// MCP pages read the page server's global aliases; `attach:` belongs to `n6k-serve page`.
function checkNoAttach(content: string): void {
  if ("attach" in frontmatter(content))
    throw new PagesError(
      "pages have no attach: frontmatter; attach catalogs with the attach tool and use their aliases",
    );
}

// Pages are `<page>.mdx` files in PAGES_DIR.
// `title:` in the frontmatter, else the page id; malformed frontmatter is the build's error to report.
function titleOf(mdx: string, page: string): string {
  let title: unknown;
  try {
    ({ title } = frontmatter(mdx));
  } catch {
    return page;
  }
  return typeof title === "string" && title.trim() !== "" ? title.trim() : page;
}

export class PageStore implements Site {
  private readonly entries = new Map<string, ServedPage>();

  constructor(
    private readonly onChange: (key: string) => void,
    private readonly sources: () => RootProps,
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
    const title = titleOf(readFileSync(file, "utf8"), page);
    const served: ServedPage = {
      title,
      key: page,
      file,
      layout: DEFAULT_LAYOUT,
      layoutProps: { page, title, source: sourceUrl(page) },
      rootProps: this.sources,
    };
    this.entries.set(page, served);
    return served;
  }

  async set(page: string, content: string): Promise<ServedPage> {
    name(page, "page");
    checkNoAttach(content);
    const file = path.join(PAGES_DIR, `${page}.mdx`);
    const existed = this.entries.has(page);
    await Bun.write(file, content);
    const served = this.entries.get(page) ?? this.load(page);
    served.title = titleOf(content, page);
    served.layoutProps.title = served.title;
    if (existed) this.onChange(page);
    return served;
  }

  remove(page: string): void {
    if (!this.entries.delete(page)) throw new PagesError(`no page ${page}`);
    rmSync(path.join(PAGES_DIR, `${page}.mdx`), { force: true });
    this.onChange(page);
  }
}
