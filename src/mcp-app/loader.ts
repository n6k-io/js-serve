import { App } from "@modelcontextprotocol/ext-apps";
import { TOKEN_HEADER, TOKEN_PARAM } from "../request";
import {
  LOGOUT_PATH,
  SIGN_IN_CSS,
  SIGN_IN_PREFIX,
  loginPath,
  signInMarkup,
  type SignIn,
} from "../sign-in";
import { PANEL_FLAG, PANEL_SIGN_OUT } from "./panel-flag";
import { messageOf } from "../errors";

const SIGN_IN_POLL_MS = 2000;
const OVERLAY_ID = "n6k-sign-in";

const app = new App(
  { name: "n6k-serve", version: "1" },
  { availableDisplayModes: ["inline", "fullscreen"] },
);

let shown = 0;

type Shown = { base: string; page: string; token: string; turn: number };

function root(): HTMLElement {
  const el = document.querySelector<HTMLElement>("#root");
  if (!el) throw new Error("n6k: no #root");
  return el;
}

function fail(message: string): void {
  hideSignIn();
  root().textContent = message;
}

function stringField(content: unknown, key: string): string | undefined {
  if (typeof content !== "object" || content === null) return undefined;
  const value: unknown = Reflect.get(content, key);
  return typeof value === "string" ? value : undefined;
}

function modulesOf(content: unknown): string[] | undefined {
  if (typeof content !== "object" || content === null) return undefined;
  if (!("modules" in content) || !Array.isArray(content.modules))
    return undefined;
  return content.modules.filter((m): m is string => typeof m === "string");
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
  let overlay = document.querySelector<HTMLElement>(`#${OVERLAY_ID}`);
  if (!overlay) {
    overlay = document.createElement("div");
    overlay.id = OVERLAY_ID;
    overlay.style.cssText = "position:fixed;inset:0;z-index:2147483647";
    document.body.append(overlay);
  }
  overlay.innerHTML = `<style>${SIGN_IN_CSS}</style>${signInMarkup(signIns, href)}`;
  for (const link of overlay.querySelectorAll<HTMLAnchorElement>(
    "a[data-alias]",
  ))
    link.addEventListener("click", (event) => {
      event.preventDefault();
      void app.openLink({ url: link.href }).then(({ isError }) => {
        const note = overlay?.querySelector("p");
        if (isError && note)
          note.textContent = `This app cannot open the sign-in link. Ask Claude to sign you in to "${page}".`;
      });
    });
}

function hideSignIn(): void {
  document.querySelector(`#${OVERLAY_ID}`)?.remove();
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
  const content = result.structuredContent;
  const modules = modulesOf(content);
  const page = stringField(content, "page");
  const url = stringField(content, "url");
  const token = stringField(content, "token");
  if (
    !modules?.length ||
    page === undefined ||
    url === undefined ||
    token === undefined
  )
    return fail("n6k: no page in tool result");
  const at: Shown = { base: new URL("/", url).href, page, token, turn };
  try {
    if (!(await whenSignedIn(at))) return;
    root().textContent = "";
    Object.assign(globalThis, {
      [PANEL_FLAG]: token,
      [PANEL_SIGN_OUT]: () => signOut(at),
    });
    for (const module of modules) await import(/* @vite-ignore */ module);
  } catch (err) {
    fail(`n6k: ${messageOf(err)}`);
  }
};

void app.connect();
