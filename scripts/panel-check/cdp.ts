// A Chrome DevTools Protocol client over the browser's debugging WebSocket.
export type Cdp = {
  send: (method: string, params?: object, sessionId?: string) => Promise<any>;
  events: { method: string; params: any; sessionId?: string }[];
  on: (method: string, fn: (params: any, sessionId?: string) => void) => void;
};

export async function cdp(port: number): Promise<Cdp> {
  let version: { webSocketDebuggerUrl: string } | undefined;
  for (let i = 0; i < 100 && !version; i++) {
    version = await fetch(`http://127.0.0.1:${port}/json/version`).then(
      (r) => r.json(),
      () => {},
    );
    if (!version) await Bun.sleep(100);
  }
  if (!version) throw new Error("chrome debugging port did not open");
  const ws = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r));
  let id = 0;
  const pending = new Map<number, (v: any) => void>();
  const events: Cdp["events"] = [];
  const listeners: [string, (params: any, sessionId?: string) => void][] = [];
  ws.addEventListener("message", (e) => {
    const msg = JSON.parse(String(e.data));
    if (msg.id === undefined) {
      events.push(msg);
      for (const [method, fn] of listeners)
        if (method === msg.method) fn(msg.params, msg.sessionId);
    } else {
      pending.get(msg.id)?.(msg.result ?? msg);
    }
  });
  return {
    events,
    on: (method, fn) => listeners.push([method, fn]),
    send: (method, params = {}, sessionId) =>
      new Promise((resolve) => {
        const n = ++id;
        pending.set(n, resolve);
        ws.send(JSON.stringify({ id: n, method, params, sessionId }));
      }),
  };
}

// Console errors and uncaught exceptions on a session, from event index `from` on.
export function errorsSince(c: Cdp, from: number, sessionId: string): string[] {
  return c.events
    .slice(from)
    .filter(
      (e) =>
        e.sessionId === sessionId &&
        (e.method === "Runtime.exceptionThrown" ||
          (e.method === "Runtime.consoleAPICalled" &&
            e.params.type === "error") ||
          (e.method === "Log.entryAdded" && e.params.entry.level === "error")),
    )
    .map((e) =>
      JSON.stringify(
        e.params.exceptionDetails ?? e.params.entry ?? e.params.args,
      ).slice(0, 400),
    );
}
