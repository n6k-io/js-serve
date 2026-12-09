import { CENTERED, Card } from "./card";

export const LOADING_TEXT = "Loading page…";
export const STATUS_ID = "n6k-status";
export const PANEL_ERROR_TITLE = "This page could not be shown";

const MESSAGE = `fixed inset-0 z-[2147483646] ${CENTERED}`;
// fill-mode-both holds opacity 0 through the delay, so a fast load never shows it.
const LOADING = `${MESSAGE} text-muted-foreground animate-in fade-in fill-mode-both delay-400 duration-200`;

export const LOADING_MARKUP = `<div class="${LOADING}">${LOADING_TEXT}</div>`;

export function Loading() {
  return <div className={LOADING}>{LOADING_TEXT}</div>;
}

export function PanelMessage({ detail }: { detail: string }) {
  return (
    <div className={MESSAGE} role="alert">
      <Card title={PANEL_ERROR_TITLE}>
        <p className="break-words whitespace-pre-wrap text-muted-foreground">
          {detail}
        </p>
      </Card>
    </div>
  );
}
