export const LOADING_TEXT = "Loading page…";
export const STATUS_ID = "n6k-status";
export const PANEL_ERROR_TITLE = "This page could not be shown";

const MESSAGE =
  "fixed inset-0 z-[2147483646] grid place-items-center bg-muted font-sans text-[15px] leading-normal text-foreground";
// fill-mode-both holds opacity 0 through the delay, so a fast load never shows it.
const LOADING = `${MESSAGE} text-muted-foreground animate-in fade-in fill-mode-both delay-400 duration-200`;

export const LOADING_MARKUP = `<div class="${LOADING}">${LOADING_TEXT}</div>`;

export function Loading() {
  return <div className={LOADING}>{LOADING_TEXT}</div>;
}

export function PanelMessage({ detail }: { detail: string }) {
  return (
    <div className={MESSAGE} role="alert">
      <main className="w-[min(24rem,90vw)] rounded-xl border bg-card p-8">
        <h1 className="mb-1 text-xl font-semibold">{PANEL_ERROR_TITLE}</h1>
        <p className="break-words whitespace-pre-wrap text-muted-foreground">
          {detail}
        </p>
      </main>
    </div>
  );
}
