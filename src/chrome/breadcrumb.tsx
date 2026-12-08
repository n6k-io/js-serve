import { Check, ChevronDown, ChevronRight } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@n6k.io/ui/components/ui/dropdown-menu";

function AppPages({
  app,
  page,
  pages,
}: {
  app: string;
  page: string;
  pages: string[];
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="inline-flex items-center gap-0.5 transition-colors outline-none hover:text-foreground">
        {app}
        <ChevronDown className="size-3.5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-auto">
        {pages.map((p) => (
          <DropdownMenuItem key={p} asChild>
            <a href={`/${app}/${p}/`}>
              <Check className={p === page ? "" : "invisible"} />
              {p}
            </a>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function Breadcrumb({
  app,
  page,
  title = page,
  pages,
}: {
  app?: string;
  page: string;
  title?: string;
  pages?: string[];
}) {
  return (
    <nav aria-label="breadcrumb" className="min-w-0">
      <ol className="flex flex-wrap items-center gap-1.5 text-sm wrap-break-word text-muted-foreground">
        {app !== undefined && (
          <>
            <li className="inline-flex items-center gap-1">
              {pages ? <AppPages app={app} page={page} pages={pages} /> : app}
            </li>
            <li role="presentation" aria-hidden="true">
              <ChevronRight className="size-3.5" />
            </li>
          </>
        )}
        <li className="inline-flex items-center gap-1">
          <span aria-current="page" className="font-normal text-foreground">
            {title}
          </span>
        </li>
      </ol>
    </nav>
  );
}
