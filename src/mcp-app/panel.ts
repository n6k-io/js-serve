import type { App } from "@modelcontextprotocol/ext-apps";
import type { DehydratedState } from "@tanstack/react-query";

export const PANEL_URI = "ui://n6k-serve/page";

export type Render = {
  html: string;
  css: string;
  state?: DehydratedState;
  aliases: string[];
  module: string;
};

export type QueryReply = {
  fields: { name: string; type: { typeId: number; scale?: number } }[];
  rows: Record<string, unknown>[];
  next?: string;
};

declare global {
  interface Window {
    __n6k: { app: App; page: string; render?: Render };
  }
}

// JSON has no bigint, Date or bytes; rows carry them tagged.
const TAG = "$n6k";

export function encodeValue(value: unknown): unknown {
  if (typeof value === "bigint")
    return { [TAG]: "bigint", v: value.toString() };
  if (value instanceof Date) return { [TAG]: "date", v: value.getTime() };
  if (value instanceof Uint8Array)
    return { [TAG]: "bytes", v: Buffer.from(value).toString("base64") };
  if (Array.isArray(value)) return value.map((v) => encodeValue(v));
  if (typeof value === "object" && value !== null)
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, encodeValue(v)]),
    );
  return value;
}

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
