import type { IncomingMessage, ServerResponse } from "node:http";
import { isIP } from "node:net";

// Vite's default `server.cors` origin.
const LOCAL_ORIGIN =
  /^https?:\/\/(?:(?:[^:]+\.)?localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/;

const PREFLIGHT_METHODS = "GET,HEAD,PUT,PATCH,POST,DELETE";

// Vite's host check, which blocks DNS rebinding: IPs, localhost and the bound host only.
export function hostAllowed(host: string | undefined, bound: string): boolean {
  if (host === undefined) return true;
  const trimmed = host.trim();
  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");
    return end !== -1 && isIP(trimmed.slice(1, end)) === 6;
  }
  const name = trimmed.split(":", 1)[0] ?? "";
  if (isIP(name) === 4) return true;
  if (name === "localhost" || name.endsWith(".localhost")) return true;
  return name === bound;
}

function allowedOrigin(
  origin: string | undefined,
  origins: string[],
): string | undefined {
  if (origins.includes("*")) return "*";
  if (origin === undefined) return undefined;
  const allowed =
    origins.length > 0 ? origins.includes(origin) : LOCAL_ORIGIN.test(origin);
  return allowed ? origin : undefined;
}

// Vite's CORS: true when it answered the request, which it does for every OPTIONS request.
export function applyCors(
  req: IncomingMessage,
  res: ServerResponse,
  origins: string[],
): boolean {
  const allowed = allowedOrigin(req.headers.origin, origins);
  if (allowed) res.setHeader("Access-Control-Allow-Origin", allowed);
  if (allowed !== "*") res.setHeader("Vary", "Origin");
  if (req.method !== "OPTIONS") return false;
  res.setHeader("Access-Control-Allow-Methods", PREFLIGHT_METHODS);
  const asked = req.headers["access-control-request-headers"];
  if (asked) {
    res.setHeader("Access-Control-Allow-Headers", asked);
    res.appendHeader("Vary", "Access-Control-Request-Headers");
  }
  res.writeHead(204, { "Content-Length": "0" });
  res.end();
  return true;
}
