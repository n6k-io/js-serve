// Renders the MCP panel the way a web host does (outer sandbox frame on a second origin,
// inner frame with the ui:// HTML) in headless Chrome: the built client, or with --dev
// Vite's against a cold cache. Needs Chrome.
import os from "node:os";
import path from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import {
  logFile,
  spawnMcp,
  stopPageServer,
  tempHome,
} from "../../src/mcp/harness";
import {
  LOADING_TEXT,
  PANEL_ERROR_TITLE,
} from "../../src/render/panel-message";
import { cdp, errorsSince } from "./cdp";
import { bundle, page } from "./html";

const CHROME =
  process.env.CHROME ??
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const DEV = process.argv.includes("--dev");
const MARKER = "panel-check-zq7";
const SCAN_WAIT_MS = 10_000;
const RENDER_TIMEOUT_MS = 60_000;
const SETTLE_MS = 5000;
// In React's production builds (its error URLs); none of the page server's scripts the panel loads may carry it.
const REACT_MARK = "https://react.dev/errors/";
const MCP_APPS = {
  extensions: {
    "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] },
  },
};

type Scenario = {
  name: string;
  // undefined: the host never sends a tool result.
  result: unknown;
  // Responses replaced in the panel frame: URL substring → body.
  replace?: Record<string, string>;
  until: (text: string) => boolean;
};

type Seen = {
  text: string;
  host: { inits: number; resultSent: number; errors: string[] };
  scripts: string[];
  consoleErrors: string[];
};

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
  const html: string = resource.text;
  const csp = (resource._meta as { ui?: { csp?: unknown } } | undefined)?.ui
    ?.csp;
  const result = set.result as {
    structuredContent: { client: string; url: string };
  };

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
  let setup: object = {};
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

  async function run(s: Scenario): Promise<Seen> {
    setup = {
      sandboxUrl: `http://localhost:${sandbox.port}/`,
      html,
      csp,
      result: s.result,
    };
    const { targetId } = await c.send("Target.createTarget", {
      url: "about:blank",
    });
    const { sessionId } = await c.send("Target.attachToTarget", {
      targetId,
      flatten: true,
    });
    const from = c.events.length;
    await c.send("Runtime.enable", {}, sessionId);
    // The sandbox origin runs in its own process: an "iframe" target, paused on attach
    // so its console is captured from the start.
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
      c.events
        .slice(from)
        .findLast(
          (e) =>
            e.method === "Target.attachedToTarget" &&
            e.sessionId === sessionId &&
            e.params.targetInfo.type === "iframe",
        )?.params.sessionId;
    for (let i = 0; i < 100 && !sandboxSession(); i++) await Bun.sleep(100);
    const sandboxId = sandboxSession();
    if (!sandboxId) throw new Error(`${s.name}: no sandbox frame`);
    await c.send("Runtime.enable", {}, sandboxId);
    await c.send("Log.enable", {}, sandboxId);
    const replace = Object.entries(s.replace ?? {});
    if (replace.length > 0) {
      c.on("Fetch.requestPaused", (params, at) => {
        if (at !== sandboxId) return;
        const hit = replace.find(([part]) => params.request.url.includes(part));
        void c.send(
          hit ? "Fetch.fulfillRequest" : "Fetch.continueRequest",
          hit
            ? {
                requestId: params.requestId,
                responseCode: 200,
                responseHeaders: [
                  { name: "content-type", value: "application/json" },
                  { name: "access-control-allow-origin", value: "*" },
                  { name: "access-control-allow-headers", value: "*" },
                ],
                body: Buffer.from(hit[1]).toString("base64"),
              }
            : { requestId: params.requestId },
          sandboxId,
        );
      });
      await c.send(
        "Fetch.enable",
        { patterns: replace.map(([part]) => ({ urlPattern: `*${part}*` })) },
        sandboxId,
      );
    }
    await c.send("Runtime.runIfWaitingForDebugger", {}, sandboxId);

    const inFrame = async (expression: string): Promise<any> => {
      const { frameTree } = await c.send("Page.getFrameTree", {}, sandboxId);
      const inner = frameTree?.childFrames?.[0]?.frame;
      if (!inner) return undefined;
      const { executionContextId } = await c.send(
        "Page.createIsolatedWorld",
        { frameId: inner.id },
        sandboxId,
      );
      const r = await c.send(
        "Runtime.evaluate",
        { expression, contextId: executionContextId, returnByValue: true },
        sandboxId,
      );
      return r?.result?.value;
    };
    const text = async (): Promise<string> =>
      (await inFrame("document.body?.innerText ?? ''")) ?? "";

    for (const end = Date.now() + RENDER_TIMEOUT_MS; Date.now() < end;) {
      if (s.until(await text())) break;
      await Bun.sleep(500);
    }
    await Bun.sleep(SETTLE_MS);
    const hostState = await c.send(
      "Runtime.evaluate",
      { expression: "JSON.stringify(window.__host)", returnByValue: true },
      sessionId,
    );
    const seen: Seen = {
      text: await text(),
      host: JSON.parse(hostState.result.value),
      scripts:
        (await inFrame(
          "performance.getEntriesByType('resource').filter(e => e.initiatorType === 'script' || e.name.endsWith('.js')).map(e => e.name)",
        )) ?? [],
      consoleErrors: errorsSince(c, from, sandboxId),
    };
    await c.send("Target.closeTarget", { targetId });
    console.log(`-- ${s.name}: ${JSON.stringify(seen.text.slice(0, 120))}`);
    if (seen.consoleErrors.length > 0)
      console.log("console errors:\n" + seen.consoleErrors.join("\n"));
    return seen;
  }

  const shown = await run({
    name: "page",
    result,
    until: (t) => t.includes(MARKER),
  });
  check(shown.text.includes(MARKER), "page renders in the panel frame");
  check(!shown.text.includes(LOADING_TEXT), "placeholder is gone");
  check(
    shown.host.inits === 1,
    `view initialized once (got ${shown.host.inits})`,
  );
  check(shown.host.resultSent === 1, "host delivered the tool result");
  const serverScripts = shown.scripts.filter((u) =>
    u.startsWith(new URL("/", result.structuredContent.url).href),
  );
  const withReact: string[] = [];
  for (const u of serverScripts) {
    const res = await fetch(u);
    const source = await res.text();
    if (source.includes(REACT_MARK)) withReact.push(u);
  }
  check(
    serverScripts.length > 0 && withReact.length === 0,
    `only the loader's React runs (React in ${JSON.stringify(withReact)})`,
  );

  const waiting = await run({
    name: "no tool result",
    result: undefined,
    until: (t) => t.includes(LOADING_TEXT),
  });
  check(waiting.text.includes(LOADING_TEXT), "placeholder shows while waiting");

  const broken = await run({
    name: "client that does not load",
    result: {
      ...result,
      structuredContent: {
        ...result.structuredContent,
        client: new URL("/_n6k/start/nope.js", result.structuredContent.url)
          .href,
      },
    },
    until: (t) => t.includes(PANEL_ERROR_TITLE),
  });
  check(
    broken.text.includes(PANEL_ERROR_TITLE),
    "client load failure shows an error",
  );

  const crashed = await run({
    name: "page that fails to render",
    result,
    replace: {
      "/_n6k/page/": JSON.stringify({ key: "x", aliases: [], layoutProps: {} }),
    },
    until: (t) => t.includes(PANEL_ERROR_TITLE),
  });
  check(
    crashed.text.includes(PANEL_ERROR_TITLE),
    "render failure shows an error",
  );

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
