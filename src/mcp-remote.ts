import {
  fromJsonSchema,
  type JsonSchemaType,
  type McpServer,
  type Prompt,
  type Tool,
} from "@modelcontextprotocol/server";
import type { RemoteListing } from "./remote-mcp";
import type { Logger } from "./log";
import type { PageServerClient } from "./page-server-client";

type Registered = { remove: () => void };

// The page server's listing as it arrives over JSON: tool schemas are JSON Schema.
export type WireListing = Omit<RemoteListing, "tools"> & {
  // Servers that could not connect, and why.
  errors: Record<string, string>;
  tools: (Omit<Tool, "inputSchema"> & { inputSchema: JsonSchemaType })[];
};

function promptSchema(prompt: Prompt): JsonSchemaType {
  const args = prompt.arguments ?? [];
  return {
    type: "object",
    properties: Object.fromEntries(
      args.map((a) => [
        a.name,
        {
          type: "string",
          ...(a.description && { description: a.description }),
        },
      ]),
    ),
    required: args.filter((a) => a.required).map((a) => a.name),
  };
}

// Serves each configured server's own MCP tools, prompts and docs from this
// process; they live in the page server, which forwards each call.
export function remoteForwarding(
  mcp: McpServer,
  pages: PageServerClient,
  log: Logger,
) {
  const registered = new Map<string, Registered>();
  let running: Promise<void> | undefined;

  const keep = (key: string, add: () => Registered, seen: Set<string>) => {
    seen.add(key);
    if (!registered.has(key)) registered.set(key, add());
  };

  const sync = async () => {
    const { tools, prompts, resources, errors } = await pages.remoteListing();
    for (const [server, error] of Object.entries(errors))
      log.warn({ server, error }, "server left out of the MCP tool listing");
    const seen = new Set<string>();
    for (const tool of tools)
      keep(
        `tool:${tool.name}`,
        () =>
          mcp.registerTool(
            tool.name,
            {
              description: tool.description,
              inputSchema: fromJsonSchema<Record<string, unknown>>(
                tool.inputSchema,
              ),
              annotations: tool.annotations,
            },
            (args) => pages.remoteTool(tool.name, args),
          ),
        seen,
      );
    for (const prompt of prompts)
      keep(
        `prompt:${prompt.name}`,
        () =>
          mcp.registerPrompt(
            prompt.name,
            {
              description: prompt.description,
              argsSchema: fromJsonSchema<Record<string, string>>(
                promptSchema(prompt),
              ),
            },
            (args) => pages.remotePrompt(prompt.name, args),
          ),
        seen,
      );
    for (const resource of resources)
      keep(
        `resource:${resource.uri}`,
        () =>
          mcp.registerResource(
            resource.name,
            resource.uri,
            {
              description: resource.description,
              mimeType: resource.mimeType,
            },
            () => pages.remoteResource(resource.uri),
          ),
        seen,
      );
    for (const [key, item] of registered)
      if (!seen.has(key)) {
        item.remove();
        registered.delete(key);
      }
  };

  // A failure leaves the last listing in place; the next sync tries again.
  return (): Promise<void> =>
    (running ??= sync()
      .catch((err: unknown) =>
        log.error({ err }, "syncing the servers' MCP tools failed"),
      )
      .finally(() => (running = undefined)));
}
