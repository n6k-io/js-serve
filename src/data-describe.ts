import type { DuckDBResultReader } from "@duckdb/node-api";
import type { Catalog } from "./remote-mcp";
import { sql } from "./data-duckdb";

type Query = (sql: string) => Promise<Record<string, unknown>[]>;

function csvField(value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

// A header line, NULL written as NULL, then the row count.
export function csv(reader: DuckDBResultReader): string {
  const lines = [
    reader
      .columnNames()
      .map((c) => csvField(c))
      .join(","),
  ];
  const rows = reader.getRows();
  for (const row of rows)
    lines.push(
      row.map((v) => (v === null ? "NULL" : csvField(String(v)))).join(","),
    );
  return `${lines.join("\n")}\n(${rows.length} row${rows.length === 1 ? "" : "s"})`;
}

// A table's docs under its perms.yml key, schema.table or catalog.schema.table.
function tableDocs(docs: Catalog | undefined, catalog: string, key: string) {
  return docs?.tables?.[key] ?? docs?.tables?.[`${catalog}.${key}`];
}

export async function describeTables(
  query: Query,
  alias: string,
  catalog: string,
  docs?: Catalog,
): Promise<string> {
  const rows = await query(
    `SELECT c.schema_name, c.table_name, c.column_name, c.data_type, coalesce(t.comment, '') AS table_comment, coalesce(c.comment, '') AS column_comment
       FROM duckdb_columns() c LEFT JOIN duckdb_tables() t USING (database_name, schema_name, table_name)
       WHERE c.database_name = ${sql(alias)} ORDER BY c.schema_name, c.table_name, c.column_index`,
  );
  if (rows.length === 0) return "no tables";
  const tables = new Map<
    string,
    { columns: string[]; comment: string; notes: string[] }
  >();
  for (const r of rows) {
    const key = `${String(r.schema_name)}.${String(r.table_name)}`;
    const name = `${alias}.${key}`;
    const notes = tableDocs(docs, catalog, key);
    let table = tables.get(name);
    if (!table) {
      table = {
        columns: [],
        comment: notes?.description || String(r.table_comment),
        notes: Object.entries(notes?.columns ?? {}).map(
          ([column, note]) => `${column}: ${note}`,
        ),
      };
      tables.set(name, table);
    }
    const column = String(r.column_name);
    table.columns.push(`${column} ${String(r.data_type)}`);
    if (r.column_comment && !notes?.columns?.[column])
      table.notes.push(`${column}: ${String(r.column_comment)}`);
  }
  const lines = [...tables].map(([name, t]) =>
    [
      `${name}: ${t.columns.join(", ")}`,
      ...(t.comment ? [`  ${t.comment}`] : []),
      ...t.notes.toSorted().map((n) => `  ${n}`),
    ].join("\n"),
  );
  return `tables:\n${lines.join("\n")}`;
}

export async function describeFunctions(
  query: Query,
  alias: string,
): Promise<string> {
  const rows = await query(
    `SELECT schema_name, function_name, function_type,
              array_to_string(list_transform(list_zip(parameters, parameter_types), lambda p: concat_ws(' ', p[1], p[2])), ', ') AS args,
              coalesce(comment, '') AS comment
       FROM duckdb_functions() WHERE database_name = ${sql(alias)} ORDER BY schema_name, function_name`,
  );
  return rows
    .map((r) => {
      const line = `${alias}.${String(r.schema_name)}.${String(r.function_name)}(${String(r.args)}): ${String(r.function_type)}`;
      return r.comment ? `${line}\n  ${String(r.comment)}` : line;
    })
    .join("\n");
}
