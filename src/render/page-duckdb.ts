import { openBrowserOrComputeDuckDB, type OpenedDuckDB } from "@n6k.io/db";
import type { N6kDuckDBOptions } from "@n6k.io/db";
import { ACCESS_TOKEN_PREFIX, COMPUTE_PREFIX } from "../request";
import type { Source } from "./page-view";

export type PageDuckDBOptions = {
  page: string;
  sources: Source[];
  // A route's URL on the n6k-serve that served the page.
  url: (path: string) => string;
  // Sent with each access-token fetch.
  headers: Record<string, string>;
  // The compute HELLO's token; without one, the page's cookie lets it in.
  token?: string;
  bundle?: N6kDuckDBOptions["bundle"];
};

async function accessToken(
  { page, url, headers }: PageDuckDBOptions,
  alias: string,
): Promise<string> {
  const res = await fetch(
    url(
      `${ACCESS_TOKEN_PREFIX}${encodeURIComponent(page)}/${encodeURIComponent(alias)}`,
    ),
    { headers, cache: "no-store" },
  );
  if (res.status === 404) return "";
  if (!res.ok)
    throw new Error(
      `n6k: access token for ${alias}: ${res.status} ${await res.text()}`,
    );
  return res.text();
}

// The page's DuckDB: in the browser when it can run there, else on the page server's compute DuckDB.
export function openPageDuckDB(
  options: PageDuckDBOptions,
): Promise<OpenedDuckDB> {
  // The library requires one token per server, so aliases on one url share a function.
  const tokens = new Map<string, () => Promise<string>>();
  const tokenFor = ({ url, alias }: Source) => {
    let token = tokens.get(url);
    if (!token) {
      token = () => accessToken(options, alias);
      tokens.set(url, token);
    }
    return token;
  };
  return openBrowserOrComputeDuckDB({
    sources: options.sources.map((s) => ({ ...s, token: tokenFor(s) })),
    compute: {
      url: options.url(COMPUTE_PREFIX + encodeURIComponent(options.page)),
      catalog: "scratch",
      ...(options.token !== undefined && { token: options.token }),
    },
    ...(options.bundle && {
      duckdb: {
        bundle: options.bundle,
        extensionRepository: new URL(options.url("/")).origin,
      },
    }),
  });
}
