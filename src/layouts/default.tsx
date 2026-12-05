import type { ReactNode } from "react";
import { Page } from "@n6k.io/ui/components";

export default function DefaultLayout({ children }: { children: ReactNode }) {
  return <Page>{children}</Page>;
}
