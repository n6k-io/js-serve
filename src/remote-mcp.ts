import { setTimeout as sleep } from "node:timers/promises";
import {
  Client,
  type GetPromptResult,
  type JSONRPCMessage,
  type Prompt,
  type ReadResourceResult,
  type Resource,
  type Tool,
  type Transport,
} from "@modelcontextprotocol/client";

// n6kd serves its catalogs' docs under this prefix (server.DocsURIPrefix).
const DOCS_PREFIX = "n6k://docs/";

const docsUri = (catalog: string) => DOCS_PREFIX + encodeURIComponent(catalog);
const docsJsonUri = (catalog: string) => `${docsUri(catalog)}?format=json`;

// MCP over an n6k connection's text frames: sent with n6k_send_text, received by its on_text UDF.
export class TextTransport implements Transport {
  onmessage?: (message: JSONRPCMessage) => void;
  onclose?: () => void;
  onerror?: (error: Error) => void;
  private closed = false;
  private readonly ended = Promise.withResolvers<void>();

  constructor(private readonly sendText: (text: string) => Promise<void>) {}

  async start(): Promise<void> {}

  async send(message: JSONRPCMessage): Promise<void> {
    if (this.closed) throw new Error("connection closed");
    await this.sendText(JSON.stringify(message));
  }

  deliver(text: string): void {
    if (this.closed) return;
    try {
      const message: JSONRPCMessage = JSON.parse(text);
      this.onmessage?.(message);
    } catch (err) {
      this.onerror?.(err instanceof Error ? err : new Error(String(err)));
    }
  }

  get isClosed(): boolean {
    return this.closed;
  }

  // Resolves once closed, or after ms.
  whenClosed(ms: number): Promise<void> {
    return Promise.race([this.ended.promise, sleep(ms)]);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.ended.resolve();
    this.onclose?.();
  }
}

// What a server serves over MCP, named for this side: tools and prompts as
// <server>_<name>, docs resources as n6k://<server>/<rest>.
export type RemoteListing = {
  tools: Tool[];
  prompts: Prompt[];
  resources: Resource[];
};

export type Catalog = {
  description?: string;
  hints?: string;
  tables?: Record<
    string,
    { description?: string; columns?: Record<string, string> }
  >;
};

export class RemoteServer {
  private constructor(
    private readonly client: Client,
    private readonly transport: TextTransport,
    readonly listing: RemoteListing,
    // Local name or URI -> the server's own.
    private readonly names: Map<string, string>,
  ) {}

  static async open(
    server: string,
    transport: TextTransport,
    version: string,
  ): Promise<RemoteServer> {
    const client = new Client({ name: "n6k-serve", version });
    await client.connect(transport);
    const names = new Map<string, string>();
    const listing: RemoteListing = { tools: [], prompts: [], resources: [] };
    const { tools } = await client.listTools();
    for (const tool of tools) {
      if (tool.inputSchema.type !== "object") continue;
      const name = `${server}_${tool.name}`;
      names.set(name, tool.name);
      listing.tools.push({ ...tool, name });
    }
    const caps = client.getServerCapabilities();
    const { prompts } = caps?.prompts
      ? await client.listPrompts()
      : { prompts: [] };
    for (const prompt of prompts) {
      const name = `${server}_${prompt.name}`;
      names.set(name, prompt.name);
      listing.prompts.push({ ...prompt, name });
    }
    const { resources } = caps?.resources
      ? await client.listResources()
      : { resources: [] };
    for (const resource of resources) {
      if (!resource.uri.startsWith(DOCS_PREFIX)) continue;
      const uri = `n6k://${server}/${resource.uri.slice(DOCS_PREFIX.length)}`;
      names.set(uri, resource.uri);
      listing.resources.push({ ...resource, uri });
    }
    return new RemoteServer(client, transport, listing, names);
  }

  get closed(): boolean {
    return this.transport.isClosed;
  }

  private own(local: string): string {
    const name = this.names.get(local);
    if (name === undefined) throw new Error(`no ${local} on this server`);
    return name;
  }

  callTool(
    local: string,
    args: Record<string, unknown> | undefined,
  ): ReturnType<Client["callTool"]> {
    return this.client.callTool({
      name: this.own(local),
      ...(args && Object.keys(args).length > 0 && { arguments: args }),
    });
  }

  getPrompt(
    local: string,
    args: Record<string, string> | undefined,
  ): Promise<GetPromptResult> {
    return this.client.getPrompt({ name: this.own(local), arguments: args });
  }

  async readResource(local: string): Promise<ReadResourceResult> {
    const uri = this.own(local);
    const result = await this.client.readResource({ uri });
    return {
      ...result,
      contents: result.contents.map((c) =>
        c.uri === uri ? { ...c, uri: local } : c,
      ),
    };
  }

  // The catalog's docs and the local URI of its full docs, if it serves them.
  async catalog(
    server: string,
    catalog: string,
  ): Promise<{ docs: Catalog; uri: string } | undefined> {
    const json = docsJsonUri(catalog);
    if (![...this.names.values()].includes(docsUri(catalog))) return undefined;
    const result = await this.client.readResource({ uri: json });
    const [first] = result.contents;
    if (!first || !("text" in first))
      throw new Error(`read docs of ${catalog}: empty`);
    const docs: Catalog = JSON.parse(first.text);
    const uri = `n6k://${server}/${docsUri(catalog).slice(DOCS_PREFIX.length)}`;
    return { docs, uri };
  }

  async close(): Promise<void> {
    await this.client.close();
  }
}
