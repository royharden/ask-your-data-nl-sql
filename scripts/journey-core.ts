// Local synthetic journey. It calls the same mock router, routing policy,
// mock SQL writer, and read-only SQL gate as the edge functions, then stores
// questions, routing, and queries in SQLite so a new process can read them.
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { mockExplain, mockWriteSql } from "../supabase/functions/_shared/mockSql.ts";
import { mockRoute } from "../supabase/functions/_shared/mockRoute.ts";
import { checkReadOnlySql } from "../supabase/functions/_shared/readonlySql.ts";
import { route, type Policy, type RoutingSchemaTable } from "../supabase/functions/_shared/routing.ts";
import { PRESETS } from "../src/lib/types.ts";

export const DEMO_SCHEMA: RoutingSchemaTable[] = [
  {
    table: "demo.products",
    columns: [
      { column: "product_id", type: "text" },
      { column: "name", type: "text" },
      { column: "revenue", type: "numeric" },
    ],
  },
  {
    table: "demo.orders",
    columns: [
      { column: "order_id", type: "text" },
      { column: "city", type: "text" },
      { column: "amount", type: "numeric" },
      { column: "product_id", type: "text" },
    ],
  },
];

const APP_SQL = `
CREATE TABLE IF NOT EXISTS questions (
  id TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  dataset TEXT NOT NULL,
  mode TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS routing (
  id TEXT PRIMARY KEY,
  question_id TEXT NOT NULL,
  decision TEXT,
  fired_rules TEXT,
  schema_slice TEXT,
  policy TEXT,
  model TEXT,
  jev_response TEXT
);
CREATE TABLE IF NOT EXISTS queries (
  id TEXT PRIMARY KEY,
  question_id TEXT NOT NULL,
  sql TEXT NOT NULL,
  valid INTEGER NOT NULL,
  error TEXT,
  row_count INTEGER,
  explanation TEXT,
  created_at TEXT NOT NULL
);
`;

export interface JourneyView {
  question: string;
  decision: string;
  reason: string;
  refused: boolean;
  sql: string | null;
  rows: Record<string, unknown>[];
  explanation: string;
  mocked: true;
  questionId: string;
}

function seedDemo(demoPath: string): void {
  const demo = new DatabaseSync(demoPath);
  demo.exec(`
    CREATE TABLE products (
      product_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      revenue REAL NOT NULL
    );
    CREATE TABLE orders (
      order_id TEXT PRIMARY KEY,
      city TEXT NOT NULL,
      amount REAL NOT NULL,
      product_id TEXT NOT NULL
    );
    INSERT INTO products (product_id, name, revenue) VALUES
      ('p1', 'Widget', 10),
      ('p2', 'Gadget', 40),
      ('p3', 'Sprocket', 25);
    INSERT INTO orders (order_id, city, amount, product_id) VALUES
      ('o1', 'Denver', 10, 'p1'),
      ('o2', 'Austin', 40, 'p2');
  `);
  demo.close();
}

export function openApp(dir: string): { app: DatabaseSync; demoPath: string } {
  fs.mkdirSync(dir, { recursive: true });
  const demoPath = path.join(dir, "demo.sqlite");
  if (!fs.existsSync(demoPath)) seedDemo(demoPath);
  const app = new DatabaseSync(path.join(dir, "app.sqlite"));
  app.exec(APP_SQL);
  return { app, demoPath };
}

export function executeReadOnly(demoPath: string, sql: string): Record<string, unknown>[] {
  const db = new DatabaseSync(":memory:");
  const escaped = demoPath.replaceAll("'", "''");
  db.exec(`ATTACH DATABASE '${escaped}' AS demo`);
  db.exec("PRAGMA query_only = ON");
  try {
    return db.prepare(sql).all() as Record<string, unknown>[];
  } finally {
    db.close();
  }
}

export function runJourney(
  dir: string,
  question: string,
  policy: Policy = PRESETS.Balanced,
): JourneyView {
  const { app, demoPath } = openApp(dir);
  try {
    const mocked = mockRoute(question, DEMO_SCHEMA);
    const decision = route(mocked.answers, policy, DEMO_SCHEMA);
    const questionId = crypto.randomUUID();
    const now = new Date().toISOString();
    app.prepare(
      "INSERT INTO questions (id, text, dataset, mode, created_at) VALUES (?, ?, 'demo', 'mock', ?)",
    ).run(questionId, question, now);
    app.prepare(
      `INSERT INTO routing (id, question_id, decision, fired_rules, schema_slice, policy, model, jev_response)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      crypto.randomUUID(),
      questionId,
      decision.decision,
      JSON.stringify(decision.firedRules),
      JSON.stringify(decision.schemaSlice),
      JSON.stringify(policy),
      mocked.model,
      JSON.stringify({ mocked: mocked.mocked, decision: decision.decision }),
    );

    if (decision.decision === "refuse_unanswerable" || decision.decision === "clarify_table") {
      return {
        question,
        decision: decision.decision,
        reason: decision.reason,
        refused: decision.decision === "refuse_unanswerable",
        sql: null,
        rows: [],
        explanation: decision.reason,
        mocked: true,
        questionId,
      };
    }

    const drafted = mockWriteSql(question, decision.schemaSlice);
    const problem = checkReadOnlySql(drafted.sql);
    if (problem) {
      app.prepare(
        `INSERT INTO queries (id, question_id, sql, valid, error, row_count, explanation, created_at)
         VALUES (?, ?, ?, 0, ?, 0, NULL, ?)`,
      ).run(crypto.randomUUID(), questionId, drafted.sql, problem, now);
      return {
        question,
        decision: decision.decision,
        reason: problem,
        refused: false,
        sql: null,
        rows: [],
        explanation: problem,
        mocked: true,
        questionId,
      };
    }

    const rows = executeReadOnly(demoPath, drafted.sql);
    const explanation = mockExplain(question, rows);
    app.prepare(
      `INSERT INTO queries (id, question_id, sql, valid, error, row_count, explanation, created_at)
       VALUES (?, ?, ?, 1, NULL, ?, ?, ?)`,
    ).run(crypto.randomUUID(), questionId, drafted.sql, rows.length, explanation, now);
    return {
      question,
      decision: decision.decision,
      reason: decision.reason,
      refused: false,
      sql: drafted.sql,
      rows,
      explanation,
      mocked: true,
      questionId,
    };
  } finally {
    app.close();
  }
}

export interface StoredRecord {
  question: { id: string; text: string; mode: string } | null;
  routing: { question_id: string; decision: string } | null;
  query: { question_id: string; sql: string; valid: number; row_count: number; explanation: string | null } | null;
}

export function readRecord(dir: string, questionId: string): StoredRecord {
  const app = new DatabaseSync(path.join(dir, "app.sqlite"), { readOnly: true });
  try {
    const question = app.prepare(
      "SELECT id, text, mode FROM questions WHERE id = ?",
    ).get(questionId) as StoredRecord["question"];
    const routing = app.prepare(
      "SELECT question_id, decision FROM routing WHERE question_id = ?",
    ).get(questionId) as StoredRecord["routing"];
    const query = app.prepare(
      "SELECT question_id, sql, valid, row_count, explanation FROM queries WHERE question_id = ?",
    ).get(questionId) as StoredRecord["query"];
    return {
      question: question ?? null,
      routing: routing ?? null,
      query: query ?? null,
    };
  } finally {
    app.close();
  }
}
