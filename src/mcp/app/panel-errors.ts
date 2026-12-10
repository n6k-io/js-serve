export const MAX_PANEL_ERRORS = 50;
export const MAX_PANEL_ERROR_CHARS = 4000;

export type PanelError = { name?: string; message: string; stack?: string };
export type ErrorSource = "error" | "unhandledrejection";
type Send = (body: { error: PanelError; source: ErrorSource }) => void;

const cut = (text: string) =>
  text.length > MAX_PANEL_ERROR_CHARS
    ? `${text.slice(0, MAX_PANEL_ERROR_CHARS)}…`
    : text;

export function errorOf(err: unknown): PanelError {
  if (!(err instanceof Error)) return { message: cut(String(err)) };
  return {
    name: err.name,
    message: cut(err.message),
    ...(err.stack !== undefined && { stack: cut(err.stack) }),
  };
}

// The server is known only once a tool result arrives: errors before then are held.
export class PanelErrors {
  private held: Parameters<Send>[0][] = [];
  private send: Send | undefined;
  private count = 0;

  report(err: unknown, source: ErrorSource): void {
    if (this.count >= MAX_PANEL_ERRORS) return;
    this.count++;
    const body = { error: errorOf(err), source };
    if (this.send) this.send(body);
    else this.held.push(body);
  }

  connect(send: Send): void {
    this.send = send;
    for (const body of this.held) send(body);
    this.held = [];
  }
}
