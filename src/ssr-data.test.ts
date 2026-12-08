import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Subprocess } from "bun";
import pino from "pino";
import { DataCore, sessionData, sourcesConfig } from "./data-core";
import { SRC_DIR } from "./paths";
import { STATE_ID, SUMMARY_ID, type ServerRender } from "./request";
import { ROOT, TEST_AUTH } from "./auth-kit";
import { startServer, type ServedPage, type Server } from "./server";
import { nativeOrReason } from "./native";

const N6KD = Bun.which("n6kd");
const PORT = 20_000 + Math.floor(Math.random() * 20_000);
const TOKEN = "ssr-test-token";

let dir: string;
let gateway: Subprocess | undefined;
let server: Server | undefined;

async function listening(port: number): Promise<void> {
  for (let i = 0; i < 100; i++) {
    try {
      const socket = await Bun.connect({
        hostname: "127.0.0.1",
        port,
        socket: { data() {} },
      });
      socket.end();
      return;
    } catch {
      await Bun.sleep(100);
    }
  }
  throw new Error(`n6kd not listening on ${port}`);
}

beforeAll(async () => {
  if (!N6KD) return;
  dir = mkdtempSync(path.join(tmpdir(), "n6k-ssr-data-"));
  gateway = Bun.spawn(
    [
      N6KD,
      "-c",
      "CREATE TABLE sales AS SELECT i AS id, i * 1.5 AS amount FROM range(10) t(i)",
      "--addr",
      `127.0.0.1:${PORT}`,
      "--api-key",
      TOKEN,
    ],
    { stdout: "ignore", stderr: "ignore" },
  );
  await listening(PORT);
  const file = path.join(dir, "sales.mdx");
  writeFileSync(file, `# Sales\n\n<Table data="db.sales" />\n`);
  const page: ServedPage = {
    title: "sales",
    key: "",
    file,
    layout: path.join(SRC_DIR, "layouts", "default.tsx"),
    layoutProps: { page: "sales", source: "/_n6k/source/" },
    dataSources: () => ({
      data: {
        db: `ws://127.0.0.1:${PORT}/ws`,
        typo: `ws://127.0.0.1:${PORT}/ws`,
      },
      tokens: { db: TOKEN, typo: TOKEN },
      catalogs: { db: "memory", typo: "datalake" },
    }),
  };
  const log = pino({ level: "silent" });
  const core = new DataCore(
    () => sourcesConfig(page.dataSources()),
    nativeOrReason(log),
    log,
    {
      token: async () => TOKEN,
      forget: () => {},
      signInLink: async () => {},
      logout: async () => [],
    },
  );
  server = await startServer(
    {
      resolve: () => ({ kind: "page", page, rest: "/" }),
      page: (key) => (key === "" ? page : undefined),
    },
    {
      hostname: "127.0.0.1",
      port: 0,
      origins: [],
      auth: TEST_AUTH,
      data: sessionData(core),
    },
  );
}, 60_000);

afterAll(async () => {
  await server?.stop();
  gateway?.kill();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

test.skipIf(!N6KD)(
  "renders server data and embeds the query cache, despite another source failing to attach",
  async () => {
    const html = await fetch(server!.url, { headers: ROOT }).then((r) =>
      r.text(),
    );
    const root = html.slice(html.indexOf(`<div id="root">`));
    expect(root).toContain("13.5");
    const state = new RegExp(
      `<script type="application/json" id="${STATE_ID}">([^<]*)</script>`,
    ).exec(html);
    expect(state).not.toBeNull();
    const parsed: { queries: { queryKey: unknown[] }[] } = JSON.parse(
      state![1]!,
    );
    expect(parsed.queries.map((q) => q.queryKey[1])).toContain(
      "SELECT * FROM db.sales",
    );
    const summary = new RegExp(
      `<script type="application/json" id="${SUMMARY_ID}">([^<]*)</script>`,
    ).exec(html);
    const render: ServerRender = JSON.parse(summary![1]!);
    expect(render.reads).toBeGreaterThan(0);
    expect(render.failures.typo).toContain("datalake");
  },
  60_000,
);
