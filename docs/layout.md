# Layout

Pages render inside a layout component. The default is a header (`Chrome`:
breadcrumb, status, a menu with view source) above the `Page` column from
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

A layout receives `LayoutProps`:

| prop     | type        |                                             |
| -------- | ----------- | ------------------------------------------- |
| `app`    | `string?`   | app name; `n6k-serve site` only             |
| `page`   | `string`    | page name                                   |
| `pages`  | `string[]?` | the app's page names; `n6k-serve site` only |
| `source` | `string`    | URL serving the page's `.mdx` source        |

Keep the header in a custom layout with `Chrome` from `@n6k.io/serve/chrome`;
leave it out for a bare page.

```tsx
import type { ReactNode } from "react";
import { Page } from "@n6k.io/ui/components";
import { Chrome, type LayoutProps } from "@n6k.io/serve/chrome";

export default function Layout({
  children,
  ...props
}: LayoutProps & { children: ReactNode }) {
  return (
    <Chrome {...props}>
      <Page className="max-w-6xl">{children}</Page>
    </Chrome>
  );
}
```
