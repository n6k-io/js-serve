import { afterAll, beforeAll, expect, test } from "bun:test";
import { DuckDBInstance, type DuckDBConnection } from "@duckdb/node-api";
import { csv, describeFunctions, describeTables } from "./data-describe";

let instance: DuckDBInstance;
let conn: DuckDBConnection;

async function rows(sql: string) {
  const reader = await conn.runAndReadAll(sql);
  return reader.getRowObjectsJS();
}

beforeAll(async () => {
  instance = await DuckDBInstance.create(":memory:");
  conn = await instance.connect();
  await conn.run(`
ATTACH ':memory:' AS remote;
CREATE TABLE remote.main.users (id INTEGER, name VARCHAR);
COMMENT ON TABLE remote.main.users IS 'One row per user';
COMMENT ON COLUMN remote.main.users.name IS 'display name';
CREATE TABLE remote.main.orders (id INTEGER, status VARCHAR);
CREATE MACRO remote.main.users_named(n) AS TABLE SELECT * FROM remote.main.users WHERE name = n;
COMMENT ON MACRO TABLE remote.main.users_named IS 'users with this name';
`);
});

afterAll(() => {
  conn.disconnectSync();
  instance.closeSync();
});

test("describeTables lists each table's columns, then its comments", async () => {
  expect(await describeTables(rows, "remote", "app")).toBe(
    [
      "tables:",
      "remote.main.orders: id INTEGER, status VARCHAR",
      "remote.main.users: id INTEGER, name VARCHAR",
      "  One row per user",
      "  name: display name",
    ].join("\n"),
  );
});

test("describeTables prefers the catalog's docs, keyed with or without the catalog", async () => {
  const docs = {
    tables: {
      "main.orders": {
        description: "One row per order",
        columns: { status: "open | shipped" },
      },
      "app.main.users": { columns: { name: "full name" } },
    },
  };
  expect(await describeTables(rows, "remote", "app", docs)).toBe(
    [
      "tables:",
      "remote.main.orders: id INTEGER, status VARCHAR",
      "  One row per order",
      "  status: open | shipped",
      "remote.main.users: id INTEGER, name VARCHAR",
      "  One row per user",
      "  name: full name",
    ].join("\n"),
  );
});

test("describeTables of a database with none", async () => {
  expect(await describeTables(rows, "nothing", "app")).toBe("no tables");
});

test("describeFunctions lists each function with its parameters, kind and comment", async () => {
  expect(await describeFunctions(rows, "remote")).toBe(
    "remote.main.users_named(n): table_macro\n  users with this name",
  );
  expect(await describeFunctions(rows, "nothing")).toBe("");
});

test("csv writes a header, quotes what needs it, NULL as NULL, then the row count", async () => {
  const reader = await conn.runAndReadAll(
    `SELECT * FROM (VALUES (1, 'a,b', NULL), (2, 'say "hi"', 'x')) t(id, "na,me", note)`,
  );
  expect(csv(reader)).toBe(
    ['id,"na,me",note', '1,"a,b",NULL', '2,"say ""hi""",x', "(2 rows)"].join(
      "\n",
    ),
  );
  expect(csv(await conn.runAndReadAll("SELECT 1 AS n"))).toBe("n\n1\n(1 row)");
});
