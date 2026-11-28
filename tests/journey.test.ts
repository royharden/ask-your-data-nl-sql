import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { checkReadOnlySql } from "../supabase/functions/_shared/readonlySql.ts";
import { route } from "../supabase/functions/_shared/routing.ts";
import { DEMO_SCHEMA, readRecord, runJourney } from "../scripts/journey-core.ts";
import { PRESETS } from "../src/lib/types.ts";

const policy = PRESETS.Balanced;
const weather = "What's the weather in Denver?";
const revenue = "Which 5 products made the most revenue?";

test("route refuses an unanswerable score before any SQL decision", () => {
  const result = route(
    { answerable: { noul: 0.1 }, table: { choice: "demo.products", confidence: 0.9 } },
    policy,
    DEMO_SCHEMA,
  );
  assert.equal(result.decision, "refuse_unanswerable");
  assert.equal(result.stop, true);
  assert.deepEqual(result.schemaSlice, []);
});

test("route asks which table when the schema question is answerable but the table is uncertain", () => {
  const result = route(
    { answerable: { noul: 0.9 }, table: { choice: "uncertain", confidence: 0.2 } },
    policy,
    DEMO_SCHEMA,
  );
  assert.equal(result.decision, "clarify_table");
  assert.equal(result.stop, true);
  assert.equal(result.schemaSlice.length, 0);
});

test("route proceeds when the table is confident", () => {
  const result = route(
    {
      answerable: { noul: 0.9 },
      table: { choice: "demo.products", confidence: 0.9 },
      needs_join: { noul: 0.1 },
      ambiguous: { noul: 0.1 },
      "col__demo.products__name": { noul: 0.9 },
      "col__demo.products__revenue": { noul: 0.9 },
    },
    policy,
    DEMO_SCHEMA,
  );
  assert.equal(result.decision, "answer");
  assert.equal(result.stop, false);
  assert.equal(result.schemaSlice[0]?.table, "demo.products");
});

test("read-only gate rejects writes, extra statements, and disallowed schemas", () => {
  assert.match(checkReadOnlySql("INSERT INTO demo.products (name) VALUES ('x')") ?? "", /SELECT/);
  assert.match(checkReadOnlySql("UPDATE demo.products SET revenue = 1") ?? "", /SELECT/);
  assert.match(checkReadOnlySql("SELECT name FROM demo.products; DELETE FROM demo.products") ?? "", /single/);
  assert.match(checkReadOnlySql("SELECT delete FROM demo.products") ?? "", /not allowed/);
  assert.match(checkReadOnlySql("SELECT * FROM public.secrets") ?? "", /demo and uploads/);
  assert.match(checkReadOnlySql("SELECT pg_sleep(1)") ?? "", /not allowed/);
  assert.equal(checkReadOnlySql("SELECT name FROM demo.products"), null);
  assert.equal(checkReadOnlySql("WITH top AS (SELECT name FROM demo.products) SELECT name FROM top"), null);
});

test("unanswerable journey refuses before SQL and the record reloads in a new process", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ayd-journey-"));
  const view = runJourney(dir, weather);
  assert.equal(view.refused, true);
  assert.equal(view.decision, "refuse_unanswerable");
  assert.equal(view.sql, null);
  assert.equal(view.rows.length, 0);
  const child = spawnSync(
    process.execPath,
    ["--experimental-strip-types", "scripts/read-record.ts", dir, view.questionId],
    { cwd: process.cwd(), encoding: "utf8" },
  );
  assert.equal(child.status, 0, child.stderr);
  const stored = JSON.parse(child.stdout);
  assert.equal(stored.question.text, weather);
  assert.equal(stored.routing.decision, "refuse_unanswerable");
  assert.equal(stored.query, null);
  const sameProcess = readRecord(dir, view.questionId);
  assert.equal(sameProcess.routing?.decision, "refuse_unanswerable");
});

test("answerable journey validates SELECT, returns rows, and reloads the query", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ayd-journey-"));
  const view = runJourney(dir, revenue);
  assert.equal(view.refused, false);
  assert.equal(view.decision, "answer");
  assert.match(view.sql ?? "", /^SELECT /);
  assert.equal(checkReadOnlySql(view.sql ?? ""), null);
  assert.deepEqual(JSON.parse(JSON.stringify(view.rows)), [
    { product_id: "p2", total: 40 },
    { product_id: "p3", total: 25 },
    { product_id: "p1", total: 10 },
  ]);
  assert.match(view.explanation, /Mock explanation/);
  const child = spawnSync(
    process.execPath,
    ["--experimental-strip-types", "scripts/read-record.ts", dir, view.questionId],
    { cwd: process.cwd(), encoding: "utf8" },
  );
  assert.equal(child.status, 0, child.stderr);
  const stored = JSON.parse(child.stdout);
  assert.equal(stored.question.text, revenue);
  assert.equal(stored.routing.decision, "answer");
  assert.equal(stored.query.sql, view.sql);
  assert.equal(stored.query.valid, 1);
  assert.equal(stored.query.row_count, 3);
  assert.equal(stored.query.explanation, view.explanation);
});
