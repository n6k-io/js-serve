import path from "node:path";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import { writeFile } from "node:fs/promises";
import { parse as parseYaml } from "yaml";
import { FAVICON, sourceUrl } from "../http/files-route";
import { PagesError, name } from "./pages";
import { escapeHtml } from "../auth/sign-in";
import type { ServedPage, Site } from "../http/server";
import type { DataSources } from "../render/vite-plugin";
import { watchDir } from "./watch";

const FRONTMATTER = /^---\s*\n([\s\S]*?)---\s*\n/;

function listing(pages: string[]): string {
  const items = pages.map(
    (page) => `<li><a href="/${page}/">${escapeHtml(page)}</a></li>`,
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
  const parsed: unknown = parseYaml(match[1]!);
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

const PAGE_FILE = /^([A-Za-z0-9_-]+)\.mdx$/;

// Pages are `<page>.mdx` files in dir; files added or removed by hand are picked up.
export class PageStore implements Site {
  private readonly entries = new Map<string, ServedPage>();
  private readonly unwatch: () => void;

  constructor(
    readonly dir: string,
    private readonly layout: string,
    private readonly onChange: (key: string) => void,
    private readonly sources: () => DataSources,
  ) {
    mkdirSync(dir, { recursive: true });
    for (const file of readdirSync(dir)) {
      const page = PAGE_FILE.exec(file)?.[1];
      if (page !== undefined) this.load(page);
    }
    this.unwatch = watchDir(dir, (file) => this.changed(file));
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

  close(): void {
    this.unwatch();
  }

  private fileOf(page: string): string {
    return path.join(this.dir, `${page}.mdx`);
  }

  private changed(file: string): void {
    const page = PAGE_FILE.exec(file)?.[1];
    if (page === undefined) return;
    if (!existsSync(this.fileOf(page))) {
      if (this.entries.delete(page)) this.onChange(page);
      return;
    }
    const served = this.entries.get(page);
    if (!served) {
      this.load(page);
      return;
    }
    this.retitle(served, readFileSync(served.file, "utf8"));
    this.onChange(page);
  }

  private retitle(served: ServedPage, content: string): void {
    served.title = titleOf(content, served.key);
    served.layoutProps.title = served.title;
  }

  private load(page: string): ServedPage {
    const file = this.fileOf(page);
    const title = titleOf(readFileSync(file, "utf8"), page);
    const served: ServedPage = {
      title,
      key: page,
      file,
      layout: this.layout,
      layoutProps: { page, title, source: sourceUrl(page) },
      dataSources: this.sources,
    };
    this.entries.set(page, served);
    return served;
  }

  async set(page: string, content: string): Promise<ServedPage> {
    name(page, "page");
    checkNoAttach(content);
    const existed = this.entries.has(page);
    await writeFile(this.fileOf(page), content);
    const served = this.entries.get(page) ?? this.load(page);
    this.retitle(served, content);
    if (existed) this.onChange(page);
    return served;
  }

  remove(page: string): void {
    if (!this.entries.delete(page)) throw new PagesError(`no page ${page}`);
    rmSync(this.fileOf(page), { force: true });
    this.onChange(page);
  }
}
