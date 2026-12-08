import { wsUrl } from "@n6k.io/runtime/ws-url";

export class UrlError extends Error {}

// n6k(s)://host[:port][/prefix][?query] as the ws(s)://…/ws it connects to; a ws(s):// URL as written.
export function toWsUrl(url: string, source: string): string {
  if (!/^(wss?|n6ks?):\/\//.test(url))
    throw new UrlError(
      `${source}: ${JSON.stringify(url)} is not a n6k(s):// or ws(s):// URL`,
    );
  return wsUrl(url);
}

// A ws(s)://host[:port][/prefix]/ws as the n6k(s):// URL n6k_connect dials; it adds the /ws.
export function extensionUrl(url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new UrlError(`server url ${JSON.stringify(url)}: not a URL`);
  }
  const scheme = { "ws:": "n6k", "wss:": "n6ks" }[parsed.protocol];
  if (!scheme) throw new UrlError(`server url ${url} must be ws:// or wss://`);
  if (!parsed.pathname.endsWith("/ws"))
    throw new UrlError(`server url ${url} must end in /ws`);
  return `${scheme}://${parsed.host}${parsed.pathname.slice(0, -3)}${parsed.search}`;
}
