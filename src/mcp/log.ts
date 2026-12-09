import {
  isJSONRPCErrorResponse,
  isJSONRPCRequest,
  isJSONRPCResultResponse,
  type Transport,
} from "@modelcontextprotocol/server";
import { brief, type Logger } from "../log";

type Started = { method: string; tool?: string; at: number };

function textOf(result: unknown): string {
  const content =
    typeof result === "object" && result !== null && "content" in result
      ? result.content
      : undefined;
  if (!Array.isArray(content)) return "";
  return content
    .map((c: unknown) =>
      typeof c === "object" && c !== null && "text" in c ? String(c.text) : "",
    )
    .join("\n");
}

// Logs each request the host sends and the reply to it: method, tool name,
// arguments, duration, and the error text of a failed call.
export function logTraffic(transport: Transport, log: Logger): void {
  const started = new Map<string | number, Started>();
  const receive = transport.onmessage;
  // eslint-disable-next-line unicorn/prefer-add-event-listener -- Transport has no addEventListener
  transport.onmessage = (message, extra) => {
    if (isJSONRPCRequest(message)) {
      const params = message.params ?? {};
      const tool =
        typeof params.name === "string"
          ? params.name
          : typeof params.uri === "string"
            ? params.uri
            : undefined;
      started.set(message.id, {
        method: message.method,
        tool,
        at: performance.now(),
      });
      log.info(
        {
          id: message.id,
          method: message.method,
          tool,
          args: brief(params.arguments),
          ...(message.method === "initialize" && {
            protocolVersion: params.protocolVersion,
            clientInfo: params.clientInfo,
            capabilities: params.capabilities,
          }),
        },
        "request",
      );
    }
    receive?.(message, extra);
  };
  const send = transport.send.bind(transport);
  transport.send = (message, options) => {
    const reply =
      isJSONRPCResultResponse(message) || isJSONRPCErrorResponse(message);
    const request =
      reply && message.id !== undefined ? started.get(message.id) : undefined;
    if (reply && request && message.id !== undefined) {
      started.delete(message.id);
      const fields = {
        id: message.id,
        method: request.method,
        tool: request.tool,
        ms: Math.round(performance.now() - request.at),
      };
      if (isJSONRPCErrorResponse(message))
        log.error({ ...fields, error: message.error }, "reply failed");
      else if (
        typeof message.result === "object" &&
        "isError" in message.result &&
        message.result.isError === true
      )
        log.warn(
          { ...fields, error: brief(textOf(message.result), 2000) },
          "tool error",
        );
      else log.info(fields, "reply");
    }
    return send(message, options);
  };
}
