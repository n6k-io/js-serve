import { useEffect, type ReactNode } from "react";
import type { LayoutProps } from "../vite-plugin";
import { Breadcrumb } from "./breadcrumb";
import { Logo } from "./logo";
import { Menu } from "./menu";
import { SourceView } from "./source-view";
import { Status } from "./status";
import { useView } from "./view";

export function Chrome({
  page,
  title = page,
  source,
  children,
}: LayoutProps & { children: ReactNode }) {
  const [view, setView] = useView();
  const file = `${page}.mdx`;
  useEffect(() => {
    document.title = title;
  }, [title, view]);
  return (
    <>
      <header className="sticky top-0 z-10 flex h-11 items-center justify-between bg-background px-4">
        <div className="flex min-w-0 items-center gap-2">
          <Logo className="size-5 shrink-0" />
          <Breadcrumb title={title} />
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Status />
          <Menu
            title={title}
            source={source}
            file={file}
            view={view}
            onView={setView}
          />
        </div>
      </header>
      {view === "source" ? <SourceView url={source} /> : children}
    </>
  );
}
