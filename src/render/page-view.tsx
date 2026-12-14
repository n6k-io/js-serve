import type { ComponentType, ReactNode } from "react";
import { N6kMdxPage, type N6kMdxPageProps } from "@n6k.io/build/mdx-page";
import { useMDXComponents } from "./mdx-components";
import type { LayoutProps } from "./vite-plugin";

export type PageJson = {
  key: string;
  mdx: Omit<N6kMdxPageProps, "components" | "modules" | "baseUrl">;
  layoutProps: LayoutProps;
  sources: Source[];
};

// A data source as openBrowserOrComputeDuckDB takes it: `url` in n6k(s):// form.
export type Source = { alias: string; url: string; catalog: string };

export type Layout = ComponentType<LayoutProps & { children: ReactNode }>;

export function PageView({ data, Layout }: { data: PageJson; Layout: Layout }) {
  const components = useMDXComponents({});
  return (
    <Layout {...data.layoutProps}>
      <N6kMdxPage
        // New controls on a reload need fresh state.
        key={data.mdx.stateKeys.join("\n")}
        {...data.mdx}
        components={components}
        baseUrl="./"
      />
    </Layout>
  );
}
