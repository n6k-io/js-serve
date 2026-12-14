import os from "node:os";
import path from "node:path";
import { mkdtempSync, readFileSync } from "node:fs";
import { tokenFile } from "../auth/auth";
import { PAGE_PREFIX, TOKEN_HEADER, TOKEN_PARAM } from "../request";
import { openPageDuckDB } from "../render/page-duckdb";
import type { PageJson } from "../render/page-view";
import { mcpStateDir } from "../paths";

const CLI = path.join(import.meta.dir, "..", "cli.ts");

export type Reply = {
  id: number;
  result?: {
    content?: { text: string }[];
    structuredContent?: Record<string, unknown>;
    _meta?: unknown;
    isError?: boolean;
    tools?: { name: string; description?: string; _meta?: unknown }[];
    resources?: { uri: string }[];
    contents?: { mimeType: string; text: string; _meta?: unknown }[];
    instructions?: string;
  };
};

export type Mcp = ReturnType<typeof spawnMcp>;

export const GRACE_MS = 500;

// A fresh HOME isolates the shared page server's lock and pages per test.
export function tempHome(): string {
  return mkdtempSync(path.join(os.tmpdir(), "n6k-serve-home-"));
}

// Without the XDG_* variables, every n6k directory of the spawned process is under HOME.
export function homeEnv(home: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env))
    if (v !== undefined && !k.startsWith("XDG_")) env[k] = v;
  return { ...env, HOME: home };
}

export const lockFile = (home: string) =>
  path.join(mcpStateDir({ HOME: home }), "server.lock");
export const logFile = (home: string) =>
  path.join(mcpStateDir({ HOME: home }), "server.log");

export function pageServerPid(home: string): number | undefined {
  try {
    const lock: { pid?: number; port?: number } = JSON.parse(
      readFileSync(lockFile(home), "utf8"),
    );
    return lock.port === undefined ? undefined : lock.pid;
  } catch {
    return undefined;
  }
}

export function stopPageServer(home: string): void {
  const pid = pageServerPid(home);
  if (pid !== undefined)
    try {
      process.kill(pid);
    } catch {
      // already gone
    }
}

export function spawnMcp(
  home: string,
  args: string[] = [],
  env: Record<string, string> = {},
) {
  const proc = Bun.spawn(["bun", CLI, "mcp", "--port", "0", ...args], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...homeEnv(home),
      N6K_UI_GRACE_MS: String(GRACE_MS),
      ...env,
    },
  });
  const lines: string[] = [];
  const waiting = new Map<number, PromiseWithResolvers<Reply>>();
  let nextId = 1;

  void (async () => {
    const decoder = new TextDecoder();
    let buf = "";
    for await (const chunk of proc.stdout) {
      buf += decoder.decode(chunk);
      let nl: number;
      while ((nl = buf.indexOf("\n")) !== -1) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        lines.push(line);
        let msg: Reply;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        waiting.get(msg.id)?.resolve(msg);
        waiting.delete(msg.id);
      }
    }
    const code = await proc.exited;
    for (const { reject } of waiting.values())
      reject(new Error(`mcp exited with ${code}`));
    waiting.clear();
  })();

  const send = (msg: object) => {
    void proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
    void proc.stdin.flush();
  };

  const request = (method: string, params: object): Promise<Reply> => {
    const id = nextId++;
    const reply = Promise.withResolvers<Reply>();
    waiting.set(id, reply);
    send({ id, method, params });
    return reply.promise;
  };

  const call = async (name: string, args: object = {}) => {
    const reply = await request("tools/call", { name, arguments: args });
    return {
      text: reply.result?.content?.[0]?.text ?? "",
      isError: reply.result?.isError === true,
    };
  };

  const init = async (capabilities: object = {}) => {
    const reply = await request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities,
      clientInfo: { name: "test", version: "0" },
    });
    send({ method: "notifications/initialized" });
    return reply;
  };

  return { proc, lines, request, call, init };
}

// A tool call, retried while the page server is still starting.
export async function settled(mcp: Mcp, name: string, args: object = {}) {
  const deadline = Date.now() + 60_000;
  for (;;) {
    const reply = await mcp.call(name, args);
    if (!reply.text.startsWith("page server still starting")) return reply;
    if (Date.now() > deadline) return reply;
    await Bun.sleep(100);
  }
}

export async function listening(url: string, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const up = await fetch(url).then(
      () => true,
      () => false,
    );
    if (up) return;
    await Bun.sleep(50);
  }
  throw new Error(`nothing listening at ${url}`);
}

// set_page's reply: `id: <id>`, then the page's URL when the host has no panel.
export function setReply(text: string): { id: string; url: string } {
  const [first = "", second = ""] = text.split("\n");
  return { id: first.replace(/^id: /, ""), url: second };
}

// The page token in a URL a tool returned, as the request header routes take.
export function tokenHeader(url: string): Record<string, string> {
  const token = new URL(url).searchParams.get(TOKEN_PARAM);
  return token === null ? {} : { [TOKEN_HEADER]: token };
}

// The root secret the servers under `home` take, as a bearer header.
export function rootHeader(home: string): Record<string, string> {
  const root = readFileSync(tokenFile({ HOME: home }), "utf8").trim();
  return { authorization: `Bearer ${root}` };
}

// A page's DuckDB as its browser opens it, with the page token from the page's URL; Bun takes the compute path.
export async function pageDuckDB(page: string, pageUrl: string) {
  const headers = tokenHeader(pageUrl);
  const url = (route: string) => new URL(route, pageUrl).href;
  const res = await fetch(url(PAGE_PREFIX + encodeURIComponent(page)), {
    headers,
  });
  if (!res.ok) throw new Error(`page ${page}: ${res.status}`);
  const { sources }: PageJson = await res.json();
  return openPageDuckDB({
    page,
    sources,
    url,
    headers,
    token: headers[TOKEN_HEADER],
  });
}
