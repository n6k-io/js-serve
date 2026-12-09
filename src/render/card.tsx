import type { ReactNode } from "react";

export const CENTERED =
  "grid place-items-center bg-muted font-sans text-[15px] leading-normal text-foreground";

export function Card({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <main className="w-[min(24rem,90vw)] rounded-xl border bg-card p-8 text-card-foreground">
      <h1 className="mb-1 text-xl font-semibold">{title}</h1>
      {children}
    </main>
  );
}
