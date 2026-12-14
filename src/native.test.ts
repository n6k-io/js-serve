import { expect, test } from "bun:test";
import pkg from "../package.json";
import { openInstance } from "./data/duckdb";
import { loadNative, loadServer, platformError } from "./native";

test.each(["n6k_client", "n6k_server"])(
  "installs the %s version pinned in package.json",
  async (name) => {
    await loadNative();
    await loadServer();
    const instance = await openInstance();
    const conn = await instance.connect();
    try {
      const reader = await conn.runAndReadAll(
        `SELECT extension_version FROM duckdb_extensions() WHERE extension_name = '${name}'`,
      );
      expect(reader.getRowObjectsJS()[0]?.extension_version).toBe(
        pkg.n6kClient,
      );
    } finally {
      conn.disconnectSync();
      instance.closeSync();
    }
  },
);

test("n6k_server is refused on a platform it is not published for", () => {
  expect(platformError("osx_arm64")).toBeUndefined();
  expect(platformError("linux_amd64")).toBeUndefined();
  expect(platformError("linux_arm64")).toBeUndefined();
  expect(platformError("windows_amd64")).toContain("windows_amd64");
});
