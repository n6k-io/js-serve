// Outer sandbox frame, on its own origin like a web host's proxy: loads the view's HTML into an
// inner frame under the resource's CSP and relays messages both ways.

type Csp = { resourceDomains?: string[]; connectDomains?: string[] };

function policy(csp: Csp): string {
  const res = (csp.resourceDomains ?? []).join(" ");
  const con = (csp.connectDomains ?? []).join(" ");
  return [
    "default-src 'none'",
    `script-src 'self' 'unsafe-inline' ${res}`,
    `style-src 'self' 'unsafe-inline' ${res}`,
    `img-src 'self' data: ${res}`,
    `font-src 'self' ${res}`,
    `media-src 'self' data: ${res}`,
    `connect-src ${con}`,
    "frame-src 'none'",
    "object-src 'none'",
  ].join("; ");
}

let inner: HTMLIFrameElement | undefined;

window.addEventListener("message", (event) => {
  const data: unknown = event.data;
  if (event.source === window.parent) {
    if (
      typeof data === "object" &&
      data !== null &&
      "method" in data &&
      data.method === "ui/notifications/sandbox-resource-ready" &&
      "params" in data
    ) {
      const { html, csp } = data.params as { html: string; csp?: Csp };
      const meta = `<meta http-equiv="Content-Security-Policy" content="${policy(csp ?? {})}">`;
      // Written into about:blank, as Claude does: a reload leaves the frame empty.
      // Before its load event, about:blank is a placeholder that the real one replaces.
      const frame = document.createElement("iframe");
      frame.sandbox.add("allow-scripts", "allow-same-origin");
      frame.addEventListener(
        "load",
        () => {
          const doc = frame.contentDocument!;
          doc.open();
          doc.write(html.replace("<head>", `<head>${meta}`));
          doc.close();
        },
        { once: true },
      );
      inner = frame;
      document.body.append(frame);
      return;
    }
    inner?.contentWindow?.postMessage(data, "*");
  } else if (inner && event.source === inner.contentWindow) {
    window.parent.postMessage(data, "*");
  }
});

window.parent.postMessage(
  {
    jsonrpc: "2.0",
    method: "ui/notifications/sandbox-proxy-ready",
    params: {},
  },
  "*",
);
