// End to end against a real OIDC data source, as Claude Desktop runs it: the
// shared page server on 54761 (the registered redirect), the panel in a
// second-origin sandbox, and the user's saved sign-in in the OS keychain.
// Shows data, signs out from the panel (no reload), signs in again through the
// issuer's login form, and shows data again.
// N6K_DATA=ws://host/ws N6K_QUERY="select …" N6K_EXPECT=text N6K_USER=… N6K_PASSWORD=… bun scripts/panel-check/sign-in.ts
import os from "node:os";
import path from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import {
  logFile,
  pageServerPid,
  spawnMcp,
  stopPageServer,
} from "../../src/mcp-harness";

const CHROME =
  process.env.CHROME ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const DATA = process.env.N6K_DATA ?? "ws://localhost:53707/ws";
const QUERY =
  process.env.N6K_QUERY ?? "select count(*) as n from warehouse.sales.orders";
const EXPECT = process.env.N6K_EXPECT ?? "83130";
const USER = process.env.N6K_USER ?? "maya";
const PASSWORD = process.env.N6K_PASSWORD ?? "pw";
const TIMEOUT_MS = 60_000;
const MCP_APPS = {
  extensions: {
    "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] },
  },
};

async function bundle(file: string): Promise<string> {
  const out = await Bun.build({
    entrypoints: [path.join(import.meta.dir, file)],
    target: "browser",
    format: "esm",
  });
  if (!out.success) throw new AggregateError(out.logs, `bundle ${file}`);
  return out.outputs[0]!.text();
}

const html = (script: string, setup = "") =>
  `<!doctype html><html><head><meta charset="utf-8"></head><body>
<script>${setup}</script><script type="module">${script.replaceAll("</script", String.raw`<\/script`)}</script>
</body></html>`;

type Event = { method: string; params: any; sessionId?: string };

async function cdp(port: number) {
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
  const events: Event[] = [];
  ws.addEventListener("message", (e) => {
    const msg = JSON.parse(String(e.data));
    if (msg.id === undefined) events.push(msg);
    else pending.get(msg.id)?.(msg.result ?? msg);
  });
  const send = (method: string, params: object = {}, sessionId?: string) =>
    new Promise<any>((resolve) => {
      const n = ++id;
      pending.set(n, resolve);
      ws.send(JSON.stringify({ id: n, method, params, sessionId }));
    });
  return { send, events };
}

// Drives the issuer's login form the way a browser would, from the panel's link.
async function logIn(link: string): Promise<string> {
  const start = await fetch(link, { redirect: "manual" });
  const authorize = start.headers.get("location");
  if (!authorize) throw new Error(`login link: HTTP ${start.status}`);
  const form = await fetch(authorize, { redirect: "manual" });
  const cookie = form.headers
    .getSetCookie()
    .map((c) => c.split(";", 1)[0])
    .join("; ");
  const page = await form.text();
  const action = /action="([^"]+)"/.exec(page)?.[1]?.replaceAll("&amp;", "&");
  if (!action) throw new Error("issuer login form not found");
  const posted = await fetch(action, {
    method: "POST",
    redirect: "manual",
    headers: { cookie, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ username: USER, password: PASSWORD }),
  });
  const callback = posted.headers.get("location");
  if (!callback) throw new Error(`issuer login: HTTP ${posted.status}`);
  const done = await fetch(callback);
  return `${done.status} ${/<h1>([^<]*)<\/h1>/.exec(await done.text())?.[1]}`;
}

// The real HOME: macOS finds the login keychain, which holds the saved sign-in, through it.
const home = os.homedir();
let PAGE = "";
const cacheDir = mkdtempSync(path.join(os.tmpdir(), "n6k-vite-cache-"));
const profile = mkdtempSync(path.join(os.tmpdir(), "n6k-chrome-"));
// A page server already running (Claude Desktop's) is used, and left running.
const ownServer = pageServerPid(home) === undefined;
const mcp = spawnMcp(home, ["--port", "54761"], {
  N6K_VITE_CACHE_DIR: cacheDir,
});
let chrome: ReturnType<typeof Bun.spawn> | undefined;
let failed = false;
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? "PASS" : "FAIL"} ${what}`);
  if (!ok) failed = true;
};

try {
  await mcp.init(MCP_APPS);
  const set = await mcp.request("tools/call", {
    name: "set_page",
    arguments: {
      mdx: `# Sign-in check\n\n<Table query={\`${QUERY}\`}/>\n`,
      attach: { warehouse: DATA },
    },
  });
  const read = await mcp.request("resources/read", {
    uri: "ui://n6k-serve/page",
  });
  const resource = read.result?.contents?.[0];
  if (!set.result || !resource)
    throw new Error("set_page or resources/read failed");
  PAGE = String(
    (set.result.structuredContent as { page?: unknown } | undefined)?.page,
  );
  const csp = (resource._meta as { ui?: { csp?: unknown } } | undefined)?.ui
    ?.csp;
  const [hostJs, sandboxJs] = await Promise.all([
    bundle("host.ts"),
    bundle("sandbox.ts"),
  ]);
  const sandbox = Bun.serve({
    port: 0,
    fetch: () =>
      new Response(html(sandboxJs), {
        headers: { "content-type": "text/html" },
      }),
  });
  const setup = {
    sandboxUrl: `http://localhost:${sandbox.port}/`,
    html: resource.text,
    csp,
    result: set.result,
  };
  const host = Bun.serve({
    port: 0,
    fetch: () =>
      new Response(
        html(
          hostJs,
          `window.__setup = ${JSON.stringify(setup).replaceAll("<", "\\" + "u003c")};`,
        ),
        { headers: { "content-type": "text/html" } },
      ),
  });

  const debugPort = 20_000 + Math.floor(Math.random() * 20_000);
  chrome = Bun.spawn(
    [
      CHROME,
      "--headless=new",
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${profile}`,
      "--disable-features=IsolateOrigins,site-per-process",
      "--no-first-run",
      "about:blank",
    ],
    { stdout: "ignore", stderr: "ignore" },
  );
  const c = await cdp(debugPort);
  const { targetId } = await c.send("Target.createTarget", {
    url: "about:blank",
  });
  const { sessionId } = await c.send("Target.attachToTarget", {
    targetId,
    flatten: true,
  });
  await c.send("Runtime.enable", {}, sessionId);
  await c.send(
    "Target.setAutoAttach",
    { autoAttach: true, waitForDebuggerOnStart: true, flatten: true },
    sessionId,
  );
  await c.send(
    "Page.navigate",
    { url: `http://127.0.0.1:${host.port}/` },
    sessionId,
  );

  const sandboxSession = (): string | undefined =>
    c.events.findLast(
      (e) =>
        e.method === "Target.attachedToTarget" &&
        e.params.targetInfo.type === "iframe",
    )?.params.sessionId;
  for (let i = 0; i < 100 && !sandboxSession(); i++) await Bun.sleep(100);
  const sandboxId = sandboxSession();
  if (!sandboxId)
    throw new Error(
      `sandbox frame never attached: ${JSON.stringify(c.events.map((e) => [e.method, e.params?.targetInfo?.type, e.params?.exceptionDetails?.exception?.description]).slice(0, 30))}`,
    );
  await c.send("Runtime.enable", {}, sandboxId);
  await c.send("Runtime.runIfWaitingForDebugger", {}, sandboxId);

  // Evaluates in the panel view's own page context, where the loader's globals live.
  const inPanel = async (expression: string): Promise<any> => {
    const { frameTree } = await c.send("Page.getFrameTree", {}, sandboxId);
    const inner = frameTree?.childFrames?.[0]?.frame;
    if (!inner) return undefined;
    const context = c.events.findLast(
      (e) =>
        e.method === "Runtime.executionContextCreated" &&
        e.sessionId === sandboxId &&
        e.params.context.auxData?.frameId === inner.id &&
        e.params.context.auxData?.isDefault,
    )?.params.context.id;
    if (context === undefined) return undefined;
    const r = await c.send(
      "Runtime.evaluate",
      {
        expression,
        contextId: context,
        returnByValue: true,
        awaitPromise: true,
      },
      sandboxId,
    );
    return r?.result?.value;
  };
  const text = () => inPanel("document.body?.innerText ?? ''");
  const until = async (what: (t: string) => boolean): Promise<string> => {
    let t = "";
    for (const end = Date.now() + TIMEOUT_MS; Date.now() < end;) {
      t = (await text()) ?? "";
      if (what(t)) break;
      await Bun.sleep(500);
    }
    return t;
  };
  const signInCard = (t: string) => t.includes("Sign in to");

  let t = await until((s) => s.includes(EXPECT) || signInCard(s));
  if (signInCard(t)) {
    console.log("not signed in yet: signing in from the panel's card");
    const link = await inPanel(
      "document.querySelector('#n6k-sign-in a')?.href",
    );
    console.log(`callback: ${await logIn(link)}`);
    t = await until((s) => s.includes(EXPECT));
  }
  check(
    t.includes(EXPECT),
    `panel shows data (${JSON.stringify(t.slice(0, 60))})`,
  );
  const source: unknown = await inPanel(
    `import("http://127.0.0.1:54761/src/chrome/source.ts").then((m) => m.fetchSource("/_n6k/source/${PAGE}")).catch((e) => "error: " + e.message)`,
  );
  check(
    typeof source === "string" && source.includes("# Sign-in check"),
    `view source reads the page's mdx (${JSON.stringify(String(source).slice(0, 60))})`,
  );

  // Resolves only once signed in again, below.
  const signedOut = inPanel("globalThis.__n6kPanelSignOut()");
  t = await until(signInCard);
  check(signInCard(t), "Sign out shows the sign-in card in the panel");
  const link: string = await inPanel(
    "document.querySelector('#n6k-sign-in a')?.href",
  );
  check(
    link?.startsWith("http://127.0.0.1:54761/_n6k/login/"),
    `card links to the page server's login (${link})`,
  );
  console.log(`callback: ${await logIn(link)}`);
  t = await until((s) => s.includes(EXPECT) && !signInCard(s));
  check(
    t.includes(EXPECT) && !signInCard(t),
    "after signing in again the panel shows data",
  );
  await signedOut;

  const hostState = await c.send(
    "Runtime.evaluate",
    { expression: "JSON.stringify(window.__host)", returnByValue: true },
    sessionId,
  );
  const state = JSON.parse(hostState.result.value) as { inits: number };
  check(state.inits === 1, `panel never reloaded (inits ${state.inits})`);
  host.stop();
  sandbox.stop();
} catch (err) {
  check(false, String(err));
} finally {
  if (failed) {
    const log = await Bun.file(logFile(home))
      .text()
      .catch(() => "");
    console.log(`page server log:\n${log}`);
  }
  chrome?.kill();
  await mcp
    .request("tools/call", { name: "remove_page", arguments: { page: PAGE } })
    .catch(() => {});
  mcp.proc.kill();
  if (ownServer) stopPageServer(home);
  for (const dir of [cacheDir, profile])
    rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
