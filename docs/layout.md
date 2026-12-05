# Layout

Pages render inside a layout component. The default is the `Page` column from
`@n6k.io/ui`. A layout is resolved like a JS import: `./x.tsx` is a file,
`@acme/layout` is a package.

```sh
n6k-serve page page.mdx --layout ./layout.tsx   # relative to the current directory
```

In a `pages.yml`, `layout:` sits at the top level or per app (the app's wins),
relative to the `pages.yml`:

```yaml
layout: ./layout.tsx
apps:
  sales:
    layout: ./sales-layout.tsx
```

```tsx
import type { ReactNode } from "react";
import { Page } from "@n6k.io/ui/components";

export default function Layout({
  children,
  app,
  page,
}: {
  children: ReactNode;
  app?: string;
  page: string;
}) {
  return (
    <>
      <header>{app ? `${app} / ${page}` : page}</header>
      <Page>{children}</Page>
    </>
  );
}
```
