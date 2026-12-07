import { sql } from "./ssr-data";

type Query = (sql: string) => Promise<Record<string, unknown>[]>;

export async function describeTables(
  query: Query,
  alias: string,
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
    const name = `${alias}.${String(r.schema_name)}.${String(r.table_name)}`;
    let table = tables.get(name);
    if (!table) {
      table = { columns: [], comment: String(r.table_comment), notes: [] };
      tables.set(name, table);
    }
    table.columns.push(`${String(r.column_name)} ${String(r.data_type)}`);
    if (r.column_comment)
      table.notes.push(`${String(r.column_name)}: ${String(r.column_comment)}`);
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
