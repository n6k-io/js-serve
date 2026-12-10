import { DataError, UNAUTHORIZED } from "./duckdb";
import type { Logger } from "../log";
import { LoginRejected } from "../auth/login-tokens";
import type { LoginHooks } from "./connections";
import {
  RETRY_MAX_MS,
  RETRY_MIN_MS,
  type Failed,
  type ServerState,
} from "./server-state";
import { messageOf } from "../errors";

export class NoLogin extends Error {}

export async function issuerOf(
  logins: LoginHooks | undefined,
  log: Logger,
  wsUrl: string,
): Promise<string | undefined> {
  try {
    return await logins?.issuer?.(wsUrl);
  } catch (err) {
    log.warn({ err, wsUrl }, "sign-in issuer lookup failed");
    return undefined;
  }
}

// Why the failure needs a sign-in; undefined when it does not.
async function signInReason(
  logins: LoginHooks | undefined,
  wsUrl: string,
  err: unknown,
  message: string,
): Promise<string | undefined> {
  if (err instanceof NoLogin || message.includes(UNAUTHORIZED))
    return "no login is saved for it";
  if (err instanceof LoginRejected)
    return "the saved login has expired or was revoked";
  // Interim: the n6k hello rejects with InvalidInputException and the app's own
  // text, so a refused login looks like any other failure. Replace with the typed
  // auth error once duckdb-n6k-protocol sends one.
  if (await logins?.offersSignIn?.(wsUrl))
    return `the server refused the connection (${message})`;
  return undefined;
}

// stamp: the stored logins as they were before the attempt.
export async function connectFailure(
  logins: LoginHooks | undefined,
  log: Logger,
  wsUrl: string,
  err: unknown,
  stamp: string | undefined,
  before?: ServerState,
): Promise<Failed> {
  log.warn({ err, wsUrl }, "connect failed");
  const message = messageOf(err);
  const why = await signInReason(logins, wsUrl, err, message);
  if (why === undefined) {
    const wait =
      before?.kind === "unreachable"
        ? Math.min(before.wait * 2, RETRY_MAX_MS)
        : RETRY_MIN_MS;
    return {
      kind: "unreachable",
      error: new DataError(`connect to ${wsUrl} failed: ${message}`),
      retryAt: Date.now() + wait,
      wait,
    };
  }
  const { host } = new URL(wsUrl);
  let link: string | undefined;
  let linkFailed = "";
  try {
    link = await logins?.signInLink(wsUrl);
  } catch (err) {
    linkFailed = ` (making a sign-in link failed: ${messageOf(err)})`;
    log.warn({ err, wsUrl }, "sign-in link failed");
  }
  const how = link
    ? `Ask the user to sign in, then retry; nothing needs restarting.\nSign in: ${link}\nOr run: n6kd auth login ${host}`
    : `Ask the user to run \`n6kd auth login ${host}\`, then retry; nothing needs restarting${linkFailed}.`;
  return {
    kind: "needs-sign-in",
    issuer: await issuerOf(logins, log, wsUrl),
    stamp,
    error: new DataError(`${host} needs a sign-in: ${why}. ${how}`),
  };
}
