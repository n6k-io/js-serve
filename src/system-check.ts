import path from "node:path";
import { openDuckDB, openInstance, type Created } from "./data/duckdb";
import { messageOf } from "./errors";
import { loadNative, loadServer, REPO, VERSION, type Native } from "./native";
import {
  cacheDir,
  configDir,
  EXTENSION_DIR,
  mcpPagesDir,
  privateDir,
  STATE_DIR,
} from "./paths";

export type CheckResult = { ok: boolean; lines: string[] };

const pass = (step: string, detail: string) =>
  `PASS ${step.padEnd(10)} ${detail}`;
const fail = (step: string, err: unknown, fix: string) =>
  `FAIL ${step.padEnd(10)} ${messageOf(err)}\n     fix: ${fix}`;

async function platform(): Promise<string> {
  try {
    const instance = await openInstance();
    const conn = await instance.connect();
    try {
      const reader = await conn.runAndReadAll("PRAGMA platform");
      return String(reader.getRowObjectsJS()[0]?.platform);
    } finally {
      conn.disconnectSync();
      instance.closeSync();
    }
  } catch (err) {
    return `unknown platform (${messageOf(err)})`;
  }
}

export async function systemCheck(): Promise<CheckResult> {
  const lines: string[] = [];
  const result = (ok: boolean) => ({ ok, lines });

  const dirs = [
    configDir(),
    STATE_DIR,
    path.dirname(mcpPagesDir()),
    cacheDir(),
  ];
  for (const dir of dirs)
    try {
      privateDir(dir);
    } catch (err) {
      lines.push(
        fail(
          "dirs",
          err,
          `cannot create ${dir}; make it writable, or set XDG_CONFIG_HOME, XDG_STATE_HOME, XDG_DATA_HOME and XDG_CACHE_HOME to a writable absolute dir`,
        ),
      );
      return result(false);
    }
  lines.push(pass("dirs", dirs.join(", ")));

  let native: Native;
  try {
    native = await loadNative();
  } catch (err) {
    const p = await platform();
    lines.push(
      fail(
        "extension",
        err,
        `n6k_client ${VERSION} for ${p} could not be installed from ${REPO}. Check network access to ${REPO}, check that a ${p} build of ${VERSION} is published there, or set N6K_EXTENSION_REPO to a repo that has one`,
      ),
    );
    return result(false);
  }
  lines.push(pass("extension", native.extension));

  let created: Created;
  try {
    created = await openDuckDB(native.extension, new Map());
  } catch (err) {
    lines.push(
      fail(
        "load",
        err,
        `httpfs or n6k_client failed to load. Delete ${EXTENSION_DIR} and rerun to reinstall; for httpfs, check network access to extensions.duckdb.org`,
      ),
    );
    return result(false);
  }
  lines.push(pass("load", "httpfs, n6k_client"));

  try {
    await created.conn.run("SELECT count(*) FROM n6k_connections()");
  } catch (err) {
    lines.push(
      fail(
        "query",
        err,
        `n6k_client ${VERSION} loaded but n6k_connections() failed; report this error to the n6k_client maintainers`,
      ),
    );
    return result(false);
  } finally {
    created.dispose();
  }
  lines.push(pass("query", "n6k_connections()"));

  try {
    lines.push(pass("server", await loadServer()));
  } catch (err) {
    const p = await platform();
    lines.push(
      fail(
        "server",
        err,
        `n6k_server ${VERSION} for ${p} could not be installed from ${REPO}. Check network access to ${REPO}, check that a ${p} build of ${VERSION} is published there, or set N6K_EXTENSION_REPO to a repo that has one`,
      ),
    );
    return result(false);
  }
  return result(true);
}
