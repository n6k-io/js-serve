import path from "node:path";
import { readdirSync } from "node:fs";
import { expect, test } from "bun:test";
import { CLIENT_DIST } from "../paths";
import { fakeRes } from "../test-kit";
import { serveClient } from "./client-route";

const WASM = "application/wasm";
const JS = "text/javascript; charset=utf-8";

test("the built DuckDB, its worker and the n6k extensions load on a cross-origin-isolated page", () => {
  const assets = readdirSync(path.join(CLIENT_DIST, "assets"));
  const version = readdirSync(CLIENT_DIST).find((d) => /^v[\d.]+$/.test(d));
  const worker = assets.find((f) => /duckdb.*\.worker-.*\.js$/.test(f));
  for (const [route, type] of [
    [`/_n6k/client/assets/${assets.find((f) => f.endsWith(".wasm"))}`, WASM],
    [`/_n6k/client/assets/${worker}`, JS],
    [`/${version}/wasm_threads/n6k_client.duckdb_extension.wasm`, WASM],
  ]) {
    const res = fakeRes();
    expect(serveClient(res, route!)).toBe(true);
    expect([route, res.status, res.headers["content-type"]]).toEqual([
      route,
      200,
      type,
    ]);
    expect(res.headers["cross-origin-embedder-policy"]).toBe("require-corp");
  }
});
