import { Readable } from "node:stream";
import type { IncomingMessage } from "node:http";
import { expect, test } from "bun:test";
import pino from "pino";
import { fakeRes } from "../test-kit";
import { MAX_PANEL_LOG_BYTES, servePanelLog } from "./panel-log-route";

function request(method: string, body = ""): IncomingMessage {
  return Object.assign(Readable.from([Buffer.from(body)]), {
    method,
  }) as unknown as IncomingMessage;
}

function capture() {
  const lines: Record<string, unknown>[] = [];
  const log = pino(
    {},
    { write: (line: string) => void lines.push(JSON.parse(line)) },
  );
  return { log, lines };
}

const post = async (
  body: string,
  { method = "POST", refused = false } = {},
) => {
  const { log, lines } = capture();
  const res = fakeRes();
  await servePanelLog(log, request(method, body), res, () => refused);
  return { status: res.status, lines };
};

test("panel log writes the posted JSON under `panel`", async () => {
  const { status, lines } = await post(
    JSON.stringify({ host: { message: {} } }),
  );
  expect(status).toBe(200);
  expect(lines).toHaveLength(1);
  expect(lines[0]!.panel).toEqual({ host: { message: {} } });
  expect(lines[0]!.msg).toBe("panel");
});

test("panel log writes a posted error at error level", async () => {
  const { status, lines } = await post(
    JSON.stringify({ error: { message: "boom" }, source: "error" }),
  );
  expect(status).toBe(200);
  expect(lines[0]!.level).toBe(50);
  expect(lines[0]!.msg).toBe("panel error");
  expect(lines[0]!.panel).toEqual({
    error: { message: "boom" },
    source: "error",
  });
});

test("panel log refuses without a token", async () => {
  const { status, lines } = await post("{}", { refused: true });
  expect(status).toBe(403);
  expect(lines).toHaveLength(0);
});

test("panel log takes POST only", async () => {
  const { status, lines } = await post("{}", { method: "GET" });
  expect(status).toBe(405);
  expect(lines).toHaveLength(0);
});

test("panel log rejects a body that is not JSON", async () => {
  const { status, lines } = await post("not json");
  expect(status).toBe(400);
  expect(lines).toHaveLength(0);
});

test("panel log rejects a body over the cap", async () => {
  const { status, lines } = await post(
    JSON.stringify({ x: "a".repeat(MAX_PANEL_LOG_BYTES) }),
  );
  expect(status).toBe(413);
  expect(lines).toHaveLength(0);
});
