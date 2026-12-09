import { useEffect, useState } from "react";
import { serverUrl, viewHeaders } from "../page-origin";
import { messageOf } from "../../errors";

export type Source =
  | { state: "loading" }
  | { state: "ok"; text: string }
  | { state: "error"; message: string };

const cache = new Map<string, Promise<string>>();

export function fetchSource(url: string): Promise<string> {
  let pending = cache.get(url);
  if (!pending) {
    pending = fetch(serverUrl(url), {
      cache: "no-store",
      headers: viewHeaders(),
    }).then(async (res) => {
      const body = await res.text();
      if (!res.ok) throw new Error(body);
      return body;
    });
    cache.set(url, pending);
    pending.catch(() => cache.delete(url));
  }
  return pending;
}

export function useSource(url: string): Source {
  const [source, setSource] = useState<Source>({ state: "loading" });
  useEffect(() => {
    let live = true;
    fetchSource(url).then(
      (text) => live && setSource({ state: "ok", text }),
      (err: unknown) =>
        live &&
        setSource({
          state: "error",
          message: messageOf(err),
        }),
    );
    return () => {
      live = false;
    };
  }, [url]);
  return source;
}

export function download(name: string, text: string): void {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: "text/markdown" }));
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}
