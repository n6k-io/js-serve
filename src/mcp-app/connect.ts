import type { ConnectionLike } from "@n6k.io/ui/lib/duckdb/types";
import { TAG, type QueryReply } from "./panel";

function tagged(value: unknown): value is { [TAG]: string; v: unknown } {
  return typeof value === "object" && value !== null && TAG in value;
}

export function decodeRow(_key: string, value: unknown): unknown {
  if (!tagged(value)) return value;
  const v = String(value.v);
  if (value[TAG] === "bigint") return BigInt(v);
  if (value[TAG] === "date") return new Date(Number(v));
  if (value[TAG] === "bytes")
    return Uint8Array.from(atob(v), (c) => c.codePointAt(0) ?? 0);
  return value;
}

async function call(args: Record<string, unknown>): Promise<QueryReply> {
  const { app } = window.__n6k;
  const result = await app.callServerTool({ name: "query", arguments: args });
  const text = result.content.find((c) => c.type === "text")?.text ?? "";
  if (result.isError) throw new Error(text);
  const reply: QueryReply = JSON.parse(text, decodeRow);
  return reply;
}

export function panelConnection(): ConnectionLike {
  return {
    async query(sql) {
      const { page } = window.__n6k;
      let reply = await call({ page, sql });
      const rows = reply.rows;
      while (reply.next) {
        reply = await call({ page, sql, cursor: reply.next });
        rows.push(...reply.rows);
      }
      return {
        schema: { fields: reply.fields },
        toArray: () => rows.map((r) => ({ toJSON: () => r })),
      };
    },
    close: async () => {},
  };
}
