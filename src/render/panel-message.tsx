export const LOADING_TEXT = "Loading page…";
export const STATUS_ID = "n6k-status";
export const PANEL_ERROR_TITLE = "This page could not be shown";

// `both` holds opacity 0 through the delay, so a fast load never shows it.
export const PANEL_MESSAGE_CSS = `
.n6k-message { position: fixed; inset: 0; z-index: 2147483646; display: grid; place-items: center; font: 15px/1.5 system-ui, sans-serif; color: #111; background: #fafafa; }
.n6k-message main { width: min(24rem, 90vw); padding: 2rem; border: 1px solid #e5e5e5; border-radius: 12px; background: #fff; }
.n6k-message h1 { margin: 0 0 .25rem; font-size: 1.25rem; }
.n6k-message p { margin: 0; color: #555; word-break: break-word; white-space: pre-wrap; }
.n6k-loading { color: #888; animation: n6k-in .2s .4s both; }
@keyframes n6k-in { from { opacity: 0 } to { opacity: 1 } }
`;

export const LOADING_MARKUP = `<div class="n6k-message n6k-loading">${LOADING_TEXT}</div>`;

export function Loading() {
  return <div className="n6k-message n6k-loading">{LOADING_TEXT}</div>;
}

export function PanelMessage({ detail }: { detail: string }) {
  return (
    <div className="n6k-message" role="alert">
      <style>{PANEL_MESSAGE_CSS}</style>
      <main>
        <h1>{PANEL_ERROR_TITLE}</h1>
        <p>{detail}</p>
      </main>
    </div>
  );
}
