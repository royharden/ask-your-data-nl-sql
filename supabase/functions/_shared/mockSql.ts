// Mock SQL and explanation used when OPENAI_API_KEY is absent.
import type { SchemaTable } from "./schema.ts";

export interface ChartSpec {
  type: "bar" | "line" | "pie" | "table";
  x?: string;
  y?: string | string[];
}

export function mockWriteSql(
  question: string,
  tables: SchemaTable[],
): { sql: string; chart: ChartSpec; assumptions: string[] } {
  const main = tables[0];
  const cols = main?.columns ?? [];
  const textCol = cols.find((c) => /text|varchar|char/i.test(c.type))?.column ?? cols[0]?.column ?? "id";
  const numCol =
    cols.find((c) => /numeric|decimal|integer|bigint|real|double/i.test(c.type))?.column ??
    cols[1]?.column ??
    "id";

  const sql =
    `SELECT ${textCol}, SUM(${numCol}) AS total\n` +
    `FROM ${main.table}\n` +
    `GROUP BY ${textCol}\n` +
    `ORDER BY total DESC\n` +
    `LIMIT 20`;

  return {
    sql,
    chart: { type: "bar", x: textCol, y: "total" },
    assumptions: [
      "Mock mode: SQL is a best-effort template.",
      `Grouped by ${textCol}, summed ${numCol}.`,
    ],
  };
}

export function mockExplain(question: string, rows: Record<string, unknown>[]): string {
  if (!rows.length) return "The query ran successfully but returned no rows.";
  const first = rows[0];
  const keys = Object.keys(first);
  const summary = keys
    .slice(0, 3)
    .map((k) => `${k} ${String(first[k])}`)
    .join(", ");
  return `Mock explanation: the query returned ${rows.length} row${rows.length === 1 ? "" : "s"}; the top row shows ${summary}. Enable the live LLM for a richer narrative answer.`;
}

