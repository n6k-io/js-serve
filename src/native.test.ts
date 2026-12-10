import { expect, test } from "bun:test";
import pkg from "../package.json";
import { openInstance } from "./data/duckdb";
import { loadNative } from "./native";

test("installs the n6k_client version pinned in package.json", async () => {
  await loadNative();
  const instance = await openInstance();
  const conn = await instance.connect();
  try {
    const reader = await conn.runAndReadAll(
      "SELECT extension_version FROM duckdb_extensions() WHERE extension_name = 'n6k_client'",
    );
    expect(reader.getRowObjectsJS()[0]?.extension_version).toBe(pkg.n6kClient);
  } finally {
    conn.disconnectSync();
    instance.closeSync();
  }
});
