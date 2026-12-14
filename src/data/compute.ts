import os from "node:os";
import path from "node:path";
import { connect } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { lockDown, openInstance, SCRATCH, setUp, sql } from "./duckdb";
import { messageOf } from "../errors";
import { loadNative, loadServer } from "../native";

export type Compute = { socket: string; dispose: () => void };

const LISTEN_MS = 10_000;

function accepts(socket: string): Promise<boolean> {
  return new Promise((resolve) => {
    const conn = connect(socket);
    conn.once("connect", () => {
      conn.destroy();
      resolve(true);
    });
    conn.once("error", () => resolve(false));
  });
}

// The DuckDB pages query on the compute path, served by n6k_server on a Unix socket. Its serve call holds one
// connection, and a libuv worker under Node, until dispose.
export async function openCompute(
  client: string,
  server: string,
  socket: string,
): Promise<Compute> {
  const secrets = mkdtempSync(path.join(os.tmpdir(), "n6k-compute-secrets-"));
  const instance = await openInstance({ secret_directory: secrets });
  const conn = await instance.connect();
  const serving = await instance.connect();
  const dispose = () => {
    serving.interrupt();
    serving.disconnectSync();
    conn.disconnectSync();
    instance.closeSync();
    rmSync(secrets, { recursive: true, force: true });
  };
  try {
    await setUp(conn, [client, server]);
    await lockDown(conn);
    let failed: string | undefined;
    serving
      .run(`CALL n6k_serve_socket(${sql(SCRATCH)}, listen => ${sql(socket)})`)
      .catch((err: unknown) => {
        failed = messageOf(err);
      });
    const deadline = Date.now() + LISTEN_MS;
    while (!(await accepts(socket))) {
      if (failed !== undefined)
        throw new Error(`n6k_serve_socket failed: ${failed}`);
      if (Date.now() > deadline)
        throw new Error(`n6k_serve_socket: ${socket} not listening`);
      await new Promise((r) => setTimeout(r, 20));
    }
  } catch (err) {
    dispose();
    throw err;
  }
  return { socket, dispose };
}

// Opens the compute DuckDB on the first call, once per process; a failure is tried again on the next call. Without
// `socket`, it listens in a temp dir of its own, short enough for sun_path, removed on dispose.
export function lazyCompute(socket?: string): {
  socket: () => Promise<string>;
  dispose: () => void;
} {
  const dir =
    socket === undefined
      ? mkdtempSync(path.join(os.tmpdir(), "n6k-compute-"))
      : undefined;
  const listen = socket ?? path.join(dir!, "c.sock");
  let opened: Promise<Compute> | undefined;
  return {
    socket: async () => {
      opened ??= (async () => {
        const { extension } = await loadNative();
        return openCompute(extension, await loadServer(), listen);
      })().catch((err: unknown) => {
        opened = undefined;
        throw err;
      });
      const { socket: path } = await opened;
      return path;
    },
    dispose: () => {
      void opened?.then(
        (c) => c.dispose(),
        () => {},
      );
      if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
    },
  };
}
