import type { ReactNode } from "react";
import { Page } from "@n6k.io/ui/components";
import { Chrome } from "../chrome/chrome";
import type { LayoutProps } from "../vite-plugin";

export default function DefaultLayout({
  children,
  ...props
}: LayoutProps & { children: ReactNode }) {
  return (
    <Chrome {...props}>
      <Page title={props.title ?? props.page}>{children}</Page>
    </Chrome>
  );
}
