// Local stand-in for the three edge functions. No TypeSafe or OpenAI calls.
import http from "node:http";
import { mockExplain, mockWriteSql } from "../supabase/functions/_shared/mockSql.ts";
import { mockRoute } from "../supabase/functions/_shared/mockRoute.ts";
import { checkReadOnlySql } from "../supabase/functions/_shared/readonlySql.ts";
import { route, type Policy, type RoutingSchemaTable } from "../supabase/functions/_shared/routing.ts";
import { PRESETS } from "../src/lib/types.ts";
import { DEMO_SCHEMA, executeReadOnly, openApp } from "./journey-core.ts";

const dir = process.argv[2];
const port = Number(process.argv[3] ?? "0");
if (!dir || !port) {
  console.error("usage: local-api.ts <data-dir> <port>");
  process.exit(2);
}

function policyOf(value: unknown): Policy {
  const p = value as Partial<Policy> | undefined;
  const base = PRESETS.Balanced;
  if (!p) return base;
  return {
    answerableMin: typeof p.answerableMin === "number" ? p.answerableMin : base.answerableMin,
    tableMinConfidence: typeof p.tableMinConfidence === "number" ? p.tableMinConfidence : base.tableMinConfidence,
    ambiguityAsk: typeof p.ambiguityAsk === "number" ? p.ambiguityAsk : base.ambiguityAsk,
    colKeep: typeof p.colKeep === "number" ? p.colKeep : base.colKeep,
  };
}

function jev(body: Record<string, unknown>) {
  const question = String(body.user_question ?? "");
  const schema = (Array.isArray(body.schema) ? body.schema : DEMO_SCHEMA) as RoutingSchemaTable[];
  const mocked = mockRoute(question, schema);
  const decision = route(mocked.answers, policyOf(body.policy), schema);
  const { app } = openApp(dir);
  const questionId = crypto.randomUUID();
  try {
    app.prepare(
      "INSERT INTO questions (id, text, dataset, mode, created_at) VALUES (?, ?, 'demo', 'mock', ?)",
    ).run(questionId, question, new Date().toISOString());
    app.prepare(
      `INSERT INTO routing (id, question_id, decision, fired_rules, schema_slice, policy, model, jev_response)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      crypto.randomUUID(),
      questionId,
      decision.decision,
      JSON.stringify(decision.firedRules),
      JSON.stringify(decision.schemaSlice),
      JSON.stringify(policyOf(body.policy)),
      mocked.model,
      JSON.stringify({ mocked: true }),
    );
  } finally {
    app.close();
  }
  return { ...mocked, question_id: questionId };
}

function writeSql(body: Record<string, unknown>) {
  const tables = (Array.isArray(body.schema) ? body.schema : []) as RoutingSchemaTable[];
  if (!tables.length) return { error: "schema is required" };
  return { ...mockWriteSql(String(body.question ?? ""), tables), mocked: true, model: "mock" };
}

function explain(body: Record<string, unknown>) {
  const rows = Array.isArray(body.rows) ? (body.rows as Record<string, unknown>[]) : [];
  const explanation = mockExplain(String(body.question ?? ""), rows);
  const queryId = body.query_id;
  if (typeof queryId === "string" && queryId) {
    const { app } = openApp(dir);
    try {
      app.prepare("UPDATE queries SET explanation = ? WHERE id = ?").run(explanation, queryId);
    } finally {
      app.close();
    }
  }
  return { explanation, mocked: true, model: "mock" };
}

function runSql(body: Record<string, unknown>) {
  const sql = String(body.sql ?? "").trim().replace(/[;\s]+$/, "");
  const problem = checkReadOnlySql(sql);
  if (problem) return { error: problem };
  const { app, demoPath } = openApp(dir);
  try {
    const started = performance.now();
    const rows = executeReadOnly(demoPath, sql);
    const execMs = Math.round(performance.now() - started);
    let queryId: string | null = null;
    if (typeof body.question_id === "string" && body.question_id) {
      queryId = crypto.randomUUID();
      app.prepare(
        `INSERT INTO queries (id, question_id, sql, valid, error, row_count, explanation, created_at)
         VALUES (?, ?, ?, 1, NULL, ?, NULL, ?)`,
      ).run(queryId, body.question_id, sql, rows.length, new Date().toISOString());
    }
    return {
      rows,
      columns: rows.length ? Object.keys(rows[0]) : [],
      row_count: rows.length,
      exec_ms: execMs,
      sql,
      truncated: false,
      query_id: queryId,
    };
  } finally {
    app.close();
  }
}

function dispatch(name: string, body: Record<string, unknown>) {
  if (name === "jev-route") return jev(body);
  if (name === "data" && body.action === "schema") return { tables: DEMO_SCHEMA };
  if (name === "data" && body.action === "run") return runSql(body);
  if (name === "llm" && body.action === "write_sql") return writeSql(body);
  if (name === "llm" && body.action === "explain") return explain(body);
  if (name === "llm" && body.action === "missing") {
    return { missing: "Mock mode: the available tables do not contain the data this question needs.", mocked: true };
  }
  return { error: "Unknown action" };
}

const server = http.createServer((req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }
  const match = req.url?.match(/^\/functions\/v1\/([^/?]+)/);
  if (!match || req.method !== "POST") {
    res.writeHead(404);
    res.end();
    return;
  }
  const chunks: Buffer[] = [];
  req.on("data", (chunk) => chunks.push(chunk as Buffer));
  req.on("end", () => {
    let body: Record<string, unknown> = {};
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>;
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid JSON" }));
      return;
    }
    const payload = dispatch(match[1], body);
    const status = payload && typeof payload === "object" && "error" in payload ? 400 : 200;
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(payload));
  });
});

server.listen(port, "127.0.0.1", () => {
  console.log(`local-api http://127.0.0.1:${port}`);
});
