import { useContext, useEffect, useState } from "react";
import { SearchContext } from "../../request";

export type View = "page" | "source";

function viewOf(search: string): View {
  return new URLSearchParams(search).get("view") === "source"
    ? "source"
    : "page";
}

export function useView(): [View, (view: View) => void] {
  const search = useContext(SearchContext);
  const [view, setView] = useState(() => viewOf(search ?? location.search));
  useEffect(() => {
    const sync = () => setView(viewOf(location.search));
    addEventListener("popstate", sync);
    return () => removeEventListener("popstate", sync);
  }, []);
  const change = (next: View) => {
    const url = new URL(location.href);
    if (next === "source") url.searchParams.set("view", "source");
    else url.searchParams.delete("view");
    history.replaceState(history.state, "", url);
    setView(next);
  };
  return [view, change];
}
