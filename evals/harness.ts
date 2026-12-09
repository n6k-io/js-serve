import os from "node:os";
import path from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import type { Subprocess } from "bun";
import { expect } from "bun:test";
import { stopPageServer } from "../src/mcp/harness";

const CLI = path.join(import.meta.dir, "..", "src", "cli.ts");
export const N6KD = Bun.which("n6kd");
export const ENABLED = process.env.N6K_EVALS === "1" && N6KD !== null;

export type Run = {
  toolCalls: string[];
  text: string;
  structured?: Record<string, unknown>;
};

const cleanups: (() => void)[] = [];
export function cleanup(): void {
  for (const fn of cleanups.splice(0).toReversed()) fn();
}

export function tempDir(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "n6k-evals-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Serves app.main.orders: alice owns ids 1 and 3, bob owns id 2.
export async function ordersServer(
  options: { apiKey?: string; perms?: string } = {},
): Promise<string> {
  const dir = tempDir();
  const boot = path.join(dir, "boot.sql");
  await Bun.write(
    boot,
    `ATTACH ':memory:' AS app;
CREATE TABLE app.main.orders (id INTEGER PRIMARY KEY, owner VARCHAR);
INSERT INTO app.main.orders VALUES (1, 'alice'), (2, 'bob'), (3, 'alice');
`,
  );
  const args = ["-f", boot];
  if (options.perms) {
    const perms = path.join(dir, "perms.yml");
    await Bun.write(perms, options.perms);
    args.push("--perms", perms);
  }
  if (options.apiKey) args.push("--api-key", options.apiKey);
  const proc = Bun.spawn([N6KD!, ...args, "--addr", "127.0.0.1:0"], {
    stdout: "ignore",
    stderr: "pipe",
  });
  cleanups.push(() => proc.kill());
  return `ws://${await listeningOn(proc)}/ws`;
}

// The host:port n6kd logs once it listens; stderr is drained to the end so it never blocks.
async function listeningOn(proc: Subprocess<"ignore", "ignore", "pipe">) {
  const found = Promise.withResolvers<string>();
  let log = "";
  void (async () => {
    const decoder = new TextDecoder();
    let ready = false;
    for await (const chunk of proc.stderr) {
      if (ready) continue;
      log += decoder.decode(chunk);
      const at = /listening on (\S+)/.exec(log);
      if (!at) continue;
      ready = true;
      found.resolve(at[1]!);
    }
    found.reject(
      new Error(
        `n6kd exited with ${await proc.exited} before listening:\n${log}`,
      ),
    );
  })();
  return found.promise;
}

// `n6k-serve mcp` with servers in its config and a fresh HOME, so no logins are stored.
export async function n6kServe(servers: Record<string, string> = {}) {
  const home = tempDir();
  const config = path.join(home, "servers.yaml");
  const entries = Object.fromEntries(
    Object.entries(servers).map(([name, url]) => [name, { url }]),
  );
  await Bun.write(config, Bun.YAML.stringify({ servers: entries }));
  cleanups.push(() => stopPageServer(home));
  return {
    command: "bun",
    args: [CLI, "mcp", "--port", "0", "--config", config],
    env: { HOME: home, PATH: process.env.PATH ?? "" },
  };
}

type McpServer = Awaited<ReturnType<typeof n6kServe>>;

// `claude -p` with only the given MCP servers; built-in tools and user settings are off.
export async function runAgent(
  prompt: string,
  servers: Record<string, McpServer> = {},
  schema?: object,
): Promise<Run> {
  const dir = tempDir();
  const args = [
    "-p",
    prompt,
    "--tools",
    "",
    "--setting-sources",
    "project",
    "--output-format",
    "stream-json",
    "--verbose",
  ];
  if (Object.keys(servers).length > 0) {
    const config = path.join(dir, "mcp.json");
    await Bun.write(config, JSON.stringify({ mcpServers: servers }));
    args.push("--mcp-config", config, "--strict-mcp-config");
    for (const name of Object.keys(servers))
      args.push("--allowedTools", `mcp__${name}`);
  }
  if (schema) args.push("--json-schema", JSON.stringify(schema));
  const proc = Bun.spawn(["claude", ...args], {
    cwd: dir,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (code !== 0) throw new Error(`claude -p: ${err}`);
  const run: Run = { toolCalls: [], text: "" };
  let done = false;
  for (const line of out.split("\n")) {
    let event: {
      type?: string;
      is_error?: boolean;
      result?: string;
      structured_output?: Record<string, unknown>;
      message?: { content?: { type: string; name?: string }[] };
    };
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (event.type === "assistant")
      for (const c of event.message?.content ?? [])
        if (c.type === "tool_use" && c.name) run.toolCalls.push(c.name);
    if (event.type === "result") {
      if (event.is_error) throw new Error(`claude -p: ${event.result}`);
      done = true;
      run.text = event.result ?? "";
      run.structured = event.structured_output;
    }
  }
  if (!done) throw new Error("claude -p: no result event in output");
  console.error(`tools: ${run.toolCalls.join(", ")}\nanswer: ${run.text}`);
  return run;
}

// Calls to the MCP tool named tool, on any server.
export function calls(run: Run, tool: string): number {
  return run.toolCalls.filter((name) => name.endsWith(`__${tool}`)).length;
}

// A tool-less agent grades the visible answer against each criterion.
export async function judge(
  answer: string,
  criteria: Record<string, string>,
): Promise<Record<string, unknown>> {
  const names = Object.keys(criteria).toSorted();
  const schema = {
    type: "object",
    properties: Object.fromEntries(names.map((n) => [n, { type: "boolean" }])),
    required: names,
    additionalProperties: false,
  };
  const list = names
    .map((n) => `- ${n}: the message ${criteria[n]}`)
    .join("\n");
  const run = await runAgent(
    "You are grading an AI assistant's final message to a user. " +
      "Answer each field strictly from what the message says; do not infer intent.\n\n" +
      `Criteria:\n${list}\n\n<message>\n${answer}\n</message>`,
    {},
    schema,
  );
  expect(run.structured).toBeDefined();
  console.error(`verdict: ${JSON.stringify(run.structured)}`);
  return run.structured ?? {};
}
