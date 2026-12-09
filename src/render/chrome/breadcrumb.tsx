export function Breadcrumb({ title }: { title: string }) {
  return (
    <nav aria-label="breadcrumb" className="min-w-0">
      <ol className="flex flex-wrap items-center gap-1.5 text-sm wrap-break-word text-muted-foreground">
        <li className="inline-flex items-center gap-1">
          <span aria-current="page" className="font-normal text-foreground">
            {title}
          </span>
        </li>
      </ol>
    </nav>
  );
}
