import type { ConnectionLike } from "@n6k.io/ui/lib/duckdb/types";
import { decodeRow, type QueryReply } from "./panel";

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
