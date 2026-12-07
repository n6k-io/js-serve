import type { ConnectionLike } from "@n6k.io/ui/lib/duckdb/types";

export const QUERY_PREFIX = "/_n6k/query/";

export const TAG = "$n6k";
export const VIEW_KEY_HEADER = "x-n6k-view-key";

export type QueryReply = {
  fields: { name: string; type: { typeId: number; scale?: number } }[];
  rows: Record<string, unknown>[];
};

function tagged(value: unknown): value is { [TAG]: string; v: unknown } {
  return typeof value === "object" && value !== null && TAG in value;
}

export function decodeValue(_key: string, value: unknown): unknown {
  if (!tagged(value)) return value;
  const v = String(value.v);
  if (value[TAG] === "bigint") return BigInt(v);
  if (value[TAG] === "date") return new Date(Number(v));
  if (value[TAG] === "bytes")
    return Uint8Array.from(atob(v), (c) => c.codePointAt(0) ?? 0);
  return value;
}

export function httpConnection(
  url: string,
  headers: Record<string, string> = {},
): ConnectionLike {
  return {
    async query(sql) {
      const res = await fetch(url, { method: "POST", body: sql, headers });
      const text = await res.text();
      if (!res.ok) throw new Error(text);
      const reply: QueryReply = JSON.parse(text, decodeValue);
      return {
        schema: { fields: reply.fields },
        toArray: () => reply.rows.map((r) => ({ toJSON: () => r })),
      };
    },
    close: async () => {},
  };
}
