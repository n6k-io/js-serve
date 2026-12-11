import type { ServerResponse } from "node:http";
import { Writable } from "node:stream";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { pino } from "pino";
import { createMcp } from "./mcp/mcp";
import type { PageServerClient } from "./page-server/client";
import { PagesError } from "./page-server/pages";

export const MCP_APPS = {
  extensions: {
    "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] },
  },
};

export type FakeRes = ServerResponse & {
  status: number | undefined;
  headers: Record<string, string>;
  body(): Promise<string>;
  bytes(): Promise<Buffer>;
};

export function fakeRes(): FakeRes {
  const chunks: Buffer[] = [];
  const done = Promise.withResolvers<void>();
  const res = new Writable({
    write(chunk: Buffer, _enc, cb) {
      chunks.push(Buffer.from(chunk));
      cb();
    },
    final(cb) {
      done.resolve();
      cb();
    },
  }) as unknown as FakeRes;
  res.headers = {};
  res.writeHead = ((status: number, headers: Record<string, string> = {}) => {
    res.status = status;
    for (const [k, v] of Object.entries(headers))
      res.headers[k.toLowerCase()] = String(v);
    return res;
  }) as FakeRes["writeHead"];
  res.setHeader = ((k: string, v: string) => {
    res.headers[k.toLowerCase()] = String(v);
    return res;
  }) as FakeRes["setHeader"];
  res.bytes = async () => {
    await done.promise;
    return Buffer.concat(chunks);
  };
  res.body = async () => {
    const bytes = await res.bytes();
    return bytes.toString("utf8");
  };
  return res;
}

export const QUIET = pino({ enabled: false });

export const FAKE_BASE = "http://127.0.0.1:4321/";

export function fakePages(
  overrides: Partial<Record<keyof PageServerClient, unknown>> = {},
): PageServerClient {
  const stored = new Map<string, string>();
  const fake = {
    baseUrl: async () => FAKE_BASE,
    pageToken: (page: string) => `tok-${page}`,
    listPages: async () =>
      [...stored.keys()].map((page) => ({
        page,
        title: page,
        url: `${FAKE_BASE}${page}/`,
      })),
    getPage: async (page: string) => {
      const mdx = stored.get(page);
      if (mdx === undefined) throw new PagesError(`no page ${page}`);
      return mdx;
    },
    setPage: async (page: string, mdx: string) => {
      stored.set(page, mdx);
      return {
        url: `${FAKE_BASE}${page}/?token=tok-${page}`,
        check: {
          sources: [],
          errors: [],
          queryErrors: [],
          pending: [],
          hasData: false,
          waitMs: 0,
        },
      };
    },
    remoteListing: async () => ({
      tools: [],
      prompts: [],
      resources: [],
      errors: {},
    }),
    ...overrides,
  };
  return fake as unknown as PageServerClient;
}

export async function mcpClient(
  pages: PageServerClient = fakePages(),
  { app, capabilities = {} }: { app?: boolean; capabilities?: object } = {},
) {
  const { mcp, sync } = createMcp(pages, "0", QUIET, app);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client(
    { name: "test", version: "0" },
    { capabilities: capabilities as never },
  );
  const notifications: string[] = [];
  client.fallbackNotificationHandler = async (n) => {
    notifications.push(n.method);
  };
  await mcp.connect(serverSide);
  await client.connect(clientSide);
  return { client, notifications, sync };
}

export function textOf(reply: { content?: unknown }): string {
  const [first] = (reply.content ?? []) as { text?: string }[];
  return first?.text ?? "";
}
