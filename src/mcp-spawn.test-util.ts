import path from "node:path";

const CLI = path.join(import.meta.dir, "cli.ts");

export type Reply = {
  id: number;
  result?: {
    content?: { text: string }[];
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
    tools?: { name: string }[];
    resources?: { uri: string }[];
    contents?: { mimeType: string; text: string; _meta?: unknown }[];
    instructions?: string;
  };
};

export type Mcp = ReturnType<typeof spawnMcp>;

export function spawnMcp(args: string[] = []) {
  const proc = Bun.spawn(["bun", CLI, "mcp", "--port", "0", ...args], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  });
  const lines: string[] = [];
  const waiting = new Map<number, (reply: Reply) => void>();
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
        const msg: Reply = JSON.parse(line);
        waiting.get(msg.id)?.(msg);
      }
    }
  })();

  const send = (msg: object) => {
    void proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
    void proc.stdin.flush();
  };

  const request = (method: string, params: object): Promise<Reply> => {
    const id = nextId++;
    const reply = new Promise<Reply>((resolve) => waiting.set(id, resolve));
    send({ id, method, params });
    return reply;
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
