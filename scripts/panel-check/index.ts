// Renders the MCP panel the way a web host does (outer sandbox frame on a second origin,
// inner frame with the ui:// HTML) in headless Chrome: the built client, or with --dev
// Vite's against a cold cache. Run with `bun run test:panel`; needs Chrome (CHROME=path to override).
import os from "node:os";
import path from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import {
  logFile,
  spawnMcp,
  stopPageServer,
  tempHome,
} from "../../src/mcp/harness";

const CHROME =
  process.env.CHROME ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const DEV = process.argv.includes("--dev");
const MARKER = "panel-check-zq7";
const SCAN_WAIT_MS = 10_000;
const RENDER_TIMEOUT_MS = 60_000;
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

const page = (script: string, setup = "") =>
  `<!doctype html><html><head><meta charset="utf-8"></head><body>
<script>${setup}</script><script type="module">${script.replaceAll("</script", String.raw`<\/script`)}</script>
</body></html>`;

type Cdp = {
  send: (method: string, params?: object, sessionId?: string) => Promise<any>;
  events: { method: string; params: any; sessionId?: string }[];
};

async function cdp(port: number): Promise<Cdp> {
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
  ws.addEventListener("message", (e) => {
    const msg = JSON.parse(String(e.data));
    if (msg.id === undefined) {
      events.push(msg);
    } else {
      pending.get(msg.id)?.(msg.result ?? msg);
    }
  });
  return {
    events,
    send: (method, params = {}, sessionId) =>
      new Promise((resolve) => {
        const n = ++id;
        pending.set(n, resolve);
        ws.send(JSON.stringify({ id: n, method, params, sessionId }));
      }),
  };
}

const home = tempHome();
const cacheDir = mkdtempSync(path.join(os.tmpdir(), "n6k-vite-cache-"));
const profile = mkdtempSync(path.join(os.tmpdir(), "n6k-chrome-"));
const mcp = spawnMcp(home, DEV ? ["--dev"] : [], {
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
  // The bug needs Vite's startup dependency scan to finish before the panel loads.
  if (DEV) await Bun.sleep(SCAN_WAIT_MS);
  const set = await mcp.request("tools/call", {
    name: "set_page",
    arguments: {
      mdx: `# ${MARKER}\n\n::Slider[n]{label="N" min=1 max=10 default=5}\n\nValue {n}\n`,
    },
  });
  const read = await mcp.request("resources/read", {
    uri: "ui://n6k-serve/page",
  });
  const resource = read.result?.contents?.[0];
  if (!set.result || !resource)
    throw new Error("set_page or resources/read failed");
  const csp = (resource._meta as { ui?: { csp?: unknown } } | undefined)?.ui
    ?.csp;

  const [hostJs, sandboxJs] = await Promise.all([
    bundle("host.ts"),
    bundle("sandbox.ts"),
  ]);
  const sandbox = Bun.serve({
    port: 0,
    fetch: () =>
      new Response(page(sandboxJs), {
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
        page(
          hostJs,
          `window.__setup = ${JSON.stringify(setup).replaceAll("<", String.raw`\u003c`)};`,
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
  const hostUrl = `http://127.0.0.1:${host.port}/`;
  const { targetId } = await c.send("Target.createTarget", {
    url: "about:blank",
  });
  const { sessionId } = await c.send("Target.attachToTarget", {
    targetId,
    flatten: true,
  });
  await c.send("Runtime.enable", {}, sessionId);
  // The sandbox origin runs in its own process: an "iframe" target, paused on attach
  // so its console is captured from the start.
  await c.send(
    "Target.setAutoAttach",
    { autoAttach: true, waitForDebuggerOnStart: true, flatten: true },
    sessionId,
  );
  await c.send("Page.navigate", { url: hostUrl }, sessionId);

  const sandboxSession = (): string | undefined =>
    c.events.findLast(
      (e) =>
        e.method === "Target.attachedToTarget" &&
        e.params.targetInfo.type === "iframe",
    )?.params.sessionId;
  for (let i = 0; i < 100 && !sandboxSession(); i++) await Bun.sleep(100);
  const sandboxId = sandboxSession();
  if (sandboxId) {
    await c.send("Runtime.enable", {}, sandboxId);
    await c.send("Log.enable", {}, sandboxId);
    await c.send("Runtime.runIfWaitingForDebugger", {}, sandboxId);
  }

  const innerText = async (): Promise<string | undefined> => {
    const session = sandboxSession();
    if (!session) return undefined;
    const { frameTree } = await c.send("Page.getFrameTree", {}, session);
    const inner = frameTree?.childFrames?.[0]?.frame;
    if (!inner) return undefined;
    const { executionContextId } = await c.send(
      "Page.createIsolatedWorld",
      { frameId: inner.id },
      session,
    );
    const r = await c.send(
      "Runtime.evaluate",
      {
        expression: "document.body?.innerText ?? ''",
        contextId: executionContextId,
      },
      session,
    );
    return r?.result?.value;
  };

  let text: string | undefined;
  for (const end = Date.now() + RENDER_TIMEOUT_MS; Date.now() < end;) {
    text = await innerText();
    if (text?.includes(MARKER)) break;
    await Bun.sleep(500);
  }
  await Bun.sleep(5000);
  text = await innerText();
  const hostState = await c.send(
    "Runtime.evaluate",
    { expression: "JSON.stringify(window.__host)", returnByValue: true },
    sessionId,
  );
  const state = JSON.parse(hostState.result.value) as {
    inits: number;
    resultSent: number;
    errors: string[];
  };
  const consoleErrors = c.events
    .filter(
      (e) =>
        e.method === "Runtime.exceptionThrown" ||
        (e.method === "Runtime.consoleAPICalled" &&
          e.params.type === "error") ||
        (e.method === "Log.entryAdded" && e.params.entry.level === "error"),
    )
    .map((e) =>
      JSON.stringify(
        e.params.exceptionDetails ?? e.params.entry ?? e.params.args,
      ).slice(0, 400),
    );

  check(
    text?.includes(MARKER) ?? false,
    `page renders in the panel frame (${JSON.stringify(text?.slice(0, 80))})`,
  );
  check(state.inits === 1, `view initialized once (got ${state.inits})`);
  check(state.resultSent === 1, "host delivered the tool result");
  if (consoleErrors.length > 0)
    console.log("console errors:\n" + consoleErrors.join("\n"));
  host.stop();
  sandbox.stop();
} catch (err) {
  check(false, String(err));
} finally {
  const log = await Bun.file(logFile(home)).text();
  check(!log.includes("reloading"), "Vite never told open pages to reload");
  if (failed) console.log(`page server log:\n${log}`);
  chrome?.kill();
  mcp.proc.kill();
  stopPageServer(home);
  for (const dir of [home, cacheDir, profile])
    rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
