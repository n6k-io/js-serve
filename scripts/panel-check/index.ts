// Opens /dev/panel in headless Chrome for a page set through MCP: the built
// client, or with --dev Vite's against a cold cache. Needs Chrome.
import os from "node:os";
import path from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import {
  logFile,
  rootHeader,
  spawnMcp,
  stopPageServer,
  tempHome,
} from "../../src/mcp/harness";
import {
  LOADING_TEXT,
  PANEL_ERROR_TITLE,
} from "../../src/render/panel-message";
import {
  DEV_HOST_COUNTS,
  DEV_PANEL_PATH,
  type PanelError,
} from "../../src/mcp/app/dev-panel-setup";
import { TOKEN_PARAM } from "../../src/request";
import { cdp, errorsSince } from "./cdp";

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
  error?: PanelError;
  // Responses replaced in the panel frame: URL substring → body.
  replace?: Record<string, string>;
  until: (text: string) => boolean;
};

type Seen = {
  text: string;
  host: { inits: number; resultsSent: number };
  scripts: string[];
  alertPosition?: string;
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
  const id = /^id: (\S+)/.exec(set.result?.content?.[0]?.text ?? "")?.[1];
  if (!id) throw new Error(`set_page failed: ${JSON.stringify(set)}`);
  const show = await mcp.request("tools/call", {
    name: "show_page",
    arguments: { page: id },
  });
  const content = show.result?.structuredContent as
    { page: string; url: string } | undefined;
  if (!content) throw new Error(`show_page failed: ${JSON.stringify(show)}`);
  const base = new URL("/", content.url).href;
  const panelUrl = (error?: PanelError) => {
    const url = new URL(DEV_PANEL_PATH, base);
    url.searchParams.set("page", content.page);
    if (error) url.searchParams.set("error", error);
    return url.href;
  };

  const debugPort = 20_000 + Math.floor(Math.random() * 20_000);
  chrome = Bun.spawn(
    [
      CHROME,
      "--headless=new",
      `--remote-debugging-port=${debugPort}`,
      `--user-data-dir=${profile}`,
      // The panel frame in the page's process, so one session sees both.
      "--disable-features=IsolateOrigins,site-per-process,IsolateSandboxedIframes",
      "--no-first-run",
      "about:blank",
    ],
    { stdout: "ignore", stderr: "ignore" },
  );
  const c = await cdp(debugPort);

  async function newTab(): Promise<{ targetId: string; sessionId: string }> {
    const { targetId } = await c.send("Target.createTarget", {
      url: "about:blank",
    });
    const { sessionId } = await c.send("Target.attachToTarget", {
      targetId,
      flatten: true,
    });
    await c.send("Runtime.enable", {}, sessionId);
    await c.send("Log.enable", {}, sessionId);
    return { targetId, sessionId };
  }

  // The root token as ?token= leaves a session cookie in the profile for every later scenario.
  const signIn = new URL(panelUrl());
  signIn.searchParams.set(
    TOKEN_PARAM,
    rootHeader(home).authorization!.slice("Bearer ".length),
  );
  const first = await newTab();
  await c.send("Page.navigate", { url: signIn.href }, first.sessionId);
  await Bun.sleep(1000);
  await c.send("Target.closeTarget", { targetId: first.targetId });

  async function run(s: Scenario): Promise<Seen> {
    const from = c.events.length;
    const { targetId, sessionId } = await newTab();
    const replace = Object.entries(s.replace ?? {});
    if (replace.length > 0) {
      c.on("Fetch.requestPaused", (params, at) => {
        if (at !== sessionId) return;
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
          sessionId,
        );
      });
      await c.send(
        "Fetch.enable",
        { patterns: replace.map(([part]) => ({ urlPattern: `*${part}*` })) },
        sessionId,
      );
    }
    await c.send("Page.navigate", { url: panelUrl(s.error) }, sessionId);

    const inFrame = async (expression: string): Promise<any> => {
      const { frameTree } = await c.send("Page.getFrameTree", {}, sessionId);
      const inner = frameTree?.childFrames?.[0]?.frame;
      if (!inner) return undefined;
      const { executionContextId } = await c.send(
        "Page.createIsolatedWorld",
        { frameId: inner.id },
        sessionId,
      );
      const r = await c.send(
        "Runtime.evaluate",
        { expression, contextId: executionContextId, returnByValue: true },
        sessionId,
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
    const counts = await c.send(
      "Runtime.evaluate",
      {
        expression: `JSON.stringify(globalThis[${JSON.stringify(DEV_HOST_COUNTS)}])`,
        returnByValue: true,
      },
      sessionId,
    );
    const seen: Seen = {
      text: await text(),
      host: JSON.parse(counts.result.value),
      alertPosition: await inFrame(
        "(e => e && getComputedStyle(e).position)(document.querySelector('[role=alert]'))",
      ),
      scripts:
        (await inFrame(
          "performance.getEntriesByType('resource').filter(e => e.initiatorType === 'script' || e.name.endsWith('.js')).map(e => e.name)",
        )) ?? [],
    };
    const errors = errorsSince(c, from, sessionId);
    await c.send("Target.closeTarget", { targetId });
    console.log(`-- ${s.name}: ${JSON.stringify(seen.text.slice(0, 120))}`);
    if (errors.length > 0) console.log("console errors:\n" + errors.join("\n"));
    return seen;
  }

  const shown = await run({ name: "page", until: (t) => t.includes(MARKER) });
  check(shown.text.includes(MARKER), "page renders in the panel frame");
  check(!shown.text.includes(LOADING_TEXT), "placeholder is gone");
  check(
    shown.host.inits === 1,
    `view initialized once (got ${shown.host.inits})`,
  );
  check(shown.host.resultsSent === 1, "host delivered the tool result");
  const serverScripts = shown.scripts.filter((u) => u.startsWith(base));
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
    error: "no-result",
    until: (t) => t.includes(LOADING_TEXT),
  });
  check(waiting.text.includes(LOADING_TEXT), "placeholder shows while waiting");

  const empty = await run({
    name: "tool result without a page",
    error: "no-page",
    until: (t) => t.includes(PANEL_ERROR_TITLE),
  });
  check(
    empty.text.includes(PANEL_ERROR_TITLE),
    "result without a page shows an error",
  );
  check(
    empty.alertPosition === "fixed",
    `the error is styled by the root CSS (position ${empty.alertPosition})`,
  );

  const broken = await run({
    name: "client that does not load",
    error: "bad-client",
    until: (t) => t.includes(PANEL_ERROR_TITLE),
  });
  check(
    broken.text.includes(PANEL_ERROR_TITLE),
    "client load failure shows an error",
  );

  const crashed = await run({
    name: "page that fails to render",
    replace: {
      "/_n6k/page/": JSON.stringify({ key: "x", sources: [], layoutProps: {} }),
    },
    until: (t) => t.includes(PANEL_ERROR_TITLE),
  });
  check(
    crashed.text.includes(PANEL_ERROR_TITLE),
    "render failure shows an error",
  );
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
