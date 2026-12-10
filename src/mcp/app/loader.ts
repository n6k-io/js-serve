import { App } from "@modelcontextprotocol/ext-apps";
import {
  PANEL_LOG_PATH,
  ROOT_CSS_META,
  TOKEN_HEADER,
  TOKEN_PARAM,
} from "../../request";
import {
  LOGOUT_PATH,
  SIGN_IN_PREFIX,
  loginPath,
  type SignIn,
} from "../../auth/sign-in";
import { SignInView } from "../../auth/sign-in-view";
import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { panelHostFor } from "./panel-host";
import { PanelErrors } from "./panel-errors";
import { messageOf } from "../../errors";
import { provideReact } from "../../render/react-global";
import { Loading, PanelMessage, STATUS_ID } from "../../render/panel-message";

const SIGN_IN_POLL_MS = 2000;
const OVERLAY_ID = "n6k-sign-in";
// How long the panel waits for a tool result, and for a signed-in page to render.
const WAIT_MS = 60_000;

provideReact();

const errors = new PanelErrors();
window.addEventListener("error", (event) =>
  errors.report(event.error ?? event.message, "error"),
);
window.addEventListener("unhandledrejection", (event) =>
  errors.report(event.reason, "unhandledrejection"),
);

const rootCss = document.querySelector<HTMLMetaElement>(
  `meta[name="${CSS.escape(ROOT_CSS_META)}"]`,
)?.content;
if (rootCss) {
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = rootCss;
  document.head.append(link);
}

const app = new App(
  { name: "n6k-serve", version: "1" },
  { availableDisplayModes: ["inline", "fullscreen"] },
);

let shown = 0;

type Shown = { base: string; page: string; token: string; turn: number };

const statusElement = document.querySelector(`#${STATUS_ID}`);
if (!statusElement) throw new Error(`n6k: no #${STATUS_ID}`);
// Over #root, which the page's React owns: the placeholder, an error, or nothing.
const status = createRoot(statusElement);

function fail(detail: string): void {
  hideSignIn();
  status.render(createElement(PanelMessage, { detail }));
}

function stringField(content: unknown, key: string): string | undefined {
  if (typeof content !== "object" || content === null) return undefined;
  const value: unknown = Reflect.get(content, key);
  return typeof value === "string" ? value : undefined;
}

async function signInsFor({ base, page, token }: Shown): Promise<SignIn[]> {
  const res = await fetch(
    new URL(SIGN_IN_PREFIX + encodeURIComponent(page), base),
    { cache: "no-store", headers: { [TOKEN_HEADER]: token } },
  );
  if (!res.ok) throw new Error(`sign-in check: ${await res.text()}`);
  const signIns: SignIn[] = await res.json();
  return signIns;
}

// An overlay, not #root's content: once the page is imported, React owns #root.
function showSignIn({ base, page, token }: Shown, signIns: SignIn[]): void {
  // Opened in the browser, outside the panel: the token goes in the link.
  const href = (alias: string) => {
    const url = new URL(loginPath(alias, page), base);
    url.searchParams.set(TOKEN_PARAM, token);
    return url.href;
  };
  const open = async (url: string) => {
    const { isError } = await app.openLink({ url });
    return isError
      ? `This app cannot open the sign-in link. Ask Claude to sign you in to "${page}".`
      : undefined;
  };
  if (!overlay) {
    const element = document.createElement("div");
    element.id = OVERLAY_ID;
    element.className = "fixed inset-0 z-[2147483647]";
    document.body.append(element);
    overlay = { element, root: createRoot(element) };
  }
  overlay.root.render(createElement(SignInView, { signIns, href, open }));
}

let overlay: { element: HTMLElement; root: Root } | undefined;

function hideSignIn(): void {
  overlay?.root.unmount();
  overlay?.element.remove();
  overlay = undefined;
}

// Resolves true once every source the page reads is signed in to; false when
// another page was shown meanwhile.
async function whenSignedIn(at: Shown): Promise<boolean> {
  for (;;) {
    const signIns = await signInsFor(at);
    if (at.turn !== shown) return false;
    if (signIns.length === 0) {
      hideSignIn();
      return true;
    }
    showSignIn(at, signIns);
    await new Promise((resolve) => setTimeout(resolve, SIGN_IN_POLL_MS));
  }
}

function panelLog(at: Shown, body: unknown): void {
  // console.error, not reportError: a failed send must not report itself again.
  fetch(new URL(PANEL_LOG_PATH, at.base), {
    method: "POST",
    headers: { [TOKEN_HEADER]: at.token, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }).catch((err: unknown) => console.error("n6k: panel log", err));
}

let logging = false;

function startLogging(at: Shown): void {
  if (logging) return;
  logging = true;
  panelLog(at, {
    host: app.getHostVersion(),
    capabilities: app.getHostCapabilities(),
  });
  errors.connect((body) => panelLog(at, body));
}

async function hostCall(call: Promise<{ isError?: boolean }>, what: string) {
  const { isError } = await call;
  if (isError) throw new Error(`the host refused to ${what}`);
}

function hostFor(at: Shown, url: string) {
  const pageUrl = new URL(url);
  pageUrl.searchParams.set(TOKEN_PARAM, at.token);
  return panelHostFor(
    app.getHostCapabilities(),
    { token: at.token, pageUrl: pageUrl.href, signOut: () => signOut(at) },
    {
      sendMessage: (text) =>
        hostCall(
          app.sendMessage({ role: "user", content: [{ type: "text", text }] }),
          "send a message",
        ),
      downloadFile: (name, text) =>
        hostCall(
          app.downloadFile({
            contents: [
              {
                type: "resource",
                resource: {
                  uri: `file:///${encodeURIComponent(name)}`,
                  mimeType: "text/markdown",
                  text,
                },
              },
            ],
          }),
          "download a file",
        ),
    },
  );
}

async function signOut(at: Shown): Promise<void> {
  const res = await fetch(new URL(LOGOUT_PATH, at.base), {
    method: "POST",
    headers: { [TOKEN_HEADER]: at.token },
  });
  if (!res.ok) throw new Error(`sign out: ${await res.text()}`);
  await whenSignedIn(at);
}

app.ontoolresult = async (result) => {
  const turn = ++shown;
  const current = () => turn === shown;
  if (turn > 1) status.render(createElement(Loading));
  const content = result.structuredContent;
  const client = stringField(content, "client");
  const page = stringField(content, "page");
  const url = stringField(content, "url");
  const token = stringField(content, "token");
  if (!client || page === undefined || url === undefined || token === undefined)
    return fail("The tool result carries no page.");
  const at: Shown = { base: new URL("/", url).href, page, token, turn };
  startLogging(at);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (!(await whenSignedIn(at))) return;
    timer = setTimeout(() => {
      if (current()) fail(`The page did not load within ${WAIT_MS / 1000}s.`);
    }, WAIT_MS);
    globalThis.__n6kPanel = hostFor(at, url);
    const start: unknown = Reflect.get(
      await import(/* @vite-ignore */ client),
      "start",
    );
    if (!current()) return;
    if (typeof start !== "function") throw new Error(`${client}: no start`);
    await start(page);
    if (current()) status.render(null);
  } catch (err) {
    if (current()) fail(messageOf(err));
  } finally {
    clearTimeout(timer);
  }
};

setTimeout(() => {
  if (shown === 0) fail("No page arrived from the host.");
}, WAIT_MS);

try {
  await app.connect();
} catch (err) {
  fail(`Could not connect to the host: ${messageOf(err)}`);
}
