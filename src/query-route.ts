import type { IncomingMessage, ServerResponse } from "node:http";
import { TAG, type QueryReply } from "./query-wire";
import { SECRET_MESSAGES, type SecretProblem } from "./secret";
import type { ServerData } from "./ssr-data";
import { send, type Site } from "./server";

function encodeValue(value: unknown): unknown {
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

export async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

export async function serveQuery(
  site: Site,
  data: ServerData | undefined,
  req: IncomingMessage,
  res: ServerResponse,
  key: string,
  refused: () => SecretProblem | undefined,
): Promise<void> {
  const problem = refused();
  if (problem) return send(res, 403, SECRET_MESSAGES[problem]);
  if (req.method !== "POST") return send(res, 405, "POST the SQL");
  const page = site.page(decodeURIComponent(key));
  if (!page) return send(res, 404, `no page ${key}`);
  if (!data) return send(res, 503, "server data is off (--no-ssr)");
  const sql = await readBody(req);
  const { engine, skipped } = await data.engineFor(page.rootProps());
  if (!engine) return send(res, 503, skipped ?? `${page.key}: no data sources`);
  const conn = await engine.connect();
  try {
    const result = await conn.query(sql);
    const records = result.toArray();
    const reply: QueryReply = {
      fields: result.schema.fields.map(({ name, type }) => ({
        name,
        type: { typeId: type.typeId, scale: type.scale },
      })),
      rows: records.map((r) => r.toJSON()),
    };
    send(res, 200, JSON.stringify(encodeValue(reply)), {
      "Content-Type": "application/json",
    });
  } catch (err) {
    send(res, 400, err instanceof Error ? err.message : String(err));
  } finally {
    await conn.close();
  }
}
