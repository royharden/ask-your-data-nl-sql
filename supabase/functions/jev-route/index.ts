// "jev-route" edge function: one fan-out request to TypeSafe System One.
// Jev checks answerability, picks the table, selects relevant columns.
// Without TYPESAFE_API_KEY it falls back to a keyword-based mock router so the
// demo keeps working. The question and routing rows are recorded here with the
// service-role client (clients can no longer write those tables).
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.57.4";
import { HttpError, json, readJsonBody, serve, UpstreamError } from "../_shared/http.ts";
import { route, type JevAnswers, type Policy } from "../_shared/routing.ts";
import { parseQuestion, parseSchema, type SchemaTable } from "../_shared/schema.ts";
import { mockRoute } from "../_shared/mockRoute.ts";
import { paidFetch } from "../_shared/usage.ts";

const MODEL = "jev-1.13.0";
const TYPESAFE_URL = "https://api.typesafe.ai/v1/systemone";
const TYPESAFE = { counter: "jev-route", name: "Jev routing" };
const INPUT_COST_PER_MILLION = 0.042; // USD; output tokens are free
const MAX_COLUMNS = 40;
const MAX_BODY_BYTES = 512 * 1024;

interface Question {
  id: string;
  question: string;
  criteria?: string;
  options?: Record<string, string>;
}

interface TypeSafeAnswer {
  id?: string;
  choice?: string;
  noul?: number;
  confidence?: number;
  probabilities?: Record<string, number>;
}

interface RouteResponse {
  answers: Record<string, TypeSafeAnswer>;
  model: string;
  usage: Record<string, number>;
  latency_ms: number;
  input_tokens: number;
  cost_usd: number;
  mocked?: boolean;
}

const TRUE_CRITERIA =
  "Every fact the question needs exists in `schema`.";
const FALSE_CRITERIA =
  "The question needs data that is not in `schema`, or it is not a data question.";

serve("jev-route", async (req, db) => {
  const { body } = await readJsonBody(req, MAX_BODY_BYTES);
  const question = parseQuestion(body.user_question);
  const schema = parseSchema(body.schema);
  const mode = body.mode === "mock" ? "mock" : "live";
  const policy = body.policy === undefined ? null : parsePolicy(body.policy);

  const questionId = await recordQuestion(db, question, mode);
  const result = Deno.env.get("TYPESAFE_API_KEY")
    ? await routeWithJev(db, question, schema)
    : mockRoute(question, schema);
  await recordRouting(db, questionId, question, schema, result, policy);

  return json({ ...result, question_id: questionId });
});

function parsePolicy(value: unknown): Policy {
  const p = value as Record<string, unknown> | null;
  if (!p || typeof p !== "object") throw new HttpError(422, "Invalid policy");
  const out = {} as Policy;
  for (const key of ["answerableMin", "tableMinConfidence", "ambiguityAsk", "colKeep"] as const) {
    const v = p[key];
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 1) {
      throw new HttpError(422, "Invalid policy");
    }
    out[key] = v;
  }
  return out;
}

async function recordQuestion(
  db: SupabaseClient,
  text: string,
  mode: "live" | "mock",
): Promise<string | null> {
  const { data, error } = await db
    .from("questions")
    .insert({ text, dataset: "demo", mode })
    .select("id")
    .single();
  if (error) {
    console.error("[jev-route] could not record question", error);
    return null;
  }
  return (data as { id?: string } | null)?.id ?? null;
}

async function recordRouting(
  db: SupabaseClient,
  questionId: string | null,
  question: string,
  schema: SchemaTable[],
  result: RouteResponse,
  policy: Policy | null,
): Promise<void> {
  if (!questionId) return;
  const rr = policy ? route(result.answers as JevAnswers, policy, schema) : null;
  const { error } = await db.from("routing").insert({
    question_id: questionId,
    jev_request: { user_question: question, schema },
    jev_response: result,
    model: result.model,
    latency_ms: result.latency_ms,
    input_tokens: result.input_tokens,
    cost_usd: result.cost_usd,
    decision: rr?.decision ?? null,
    fired_rules: rr?.firedRules ?? null,
    schema_slice: rr?.schemaSlice ?? null,
    policy,
  });
  if (error) console.error("[jev-route] could not record routing", error);
}

function buildQuestions(tables: SchemaTable[]): Question[] {
  const tableNames = tables.map((t) => t.table);
  const qs: Question[] = [
    {
      id: "answerable",
      question:
        "Can `user_question` be answered using only the tables and columns in `schema`?",
      criteria: `true: ${TRUE_CRITERIA} false: ${FALSE_CRITERIA}`,
    },
    {
      id: "table",
      question:
        "Which table in `schema` is the main table needed to answer `user_question`?",
      criteria:
        "Pick exactly one option. Choose `uncertain` when no single table clearly fits.",
      options: Object.fromEntries([
        ...tableNames.map((t) => [
          t,
          `The ${t.split(".")[1]} table.`,
        ]),
        ["uncertain", "No single table clearly fits."],
      ]),
    },
    {
      id: "needs_join",
      question:
        "Does answering `user_question` require combining more than one table in `schema`?",
    },
    {
      id: "ambiguous",
      question:
        "Is `user_question` ambiguous enough that two reasonable analysts would write different queries?",
    },
  ];
  return qs;
}

function buildColumnQuestions(
  tables: SchemaTable[],
  topTables: string[],
): Question[] {
  const qs: Question[] = [];
  let count = 0;
  for (const t of tables) {
    if (!topTables.includes(t.table)) continue;
    for (const c of t.columns) {
      if (count >= MAX_COLUMNS) break;
      qs.push({
        id: `col__${t.table}__${c.column}`,
        question: `Is column \`${c.column}\` of table \`${t.table}\` needed to answer \`user_question\`?`,
      });
      count++;
    }
  }
  return qs;
}

// One TypeSafe request. paidFetch counts every attempt (and retry) against the
// daily cap before sending it; failures are logged here, never returned.
async function callTypeSafe(
  db: SupabaseClient,
  questions: Question[],
  state: Record<string, unknown>,
): Promise<{ answers: Record<string, TypeSafeAnswer>; usage: Record<string, number>; model: string }> {
  const res = await paidFetch(db, TYPESAFE, TYPESAFE_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${Deno.env.get("TYPESAFE_API_KEY")}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ model: MODEL, questions, state }),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    console.error(`[jev-route] TypeSafe returned ${res.status}: ${text.slice(0, 500)}`);
    throw new UpstreamError(TYPESAFE.name, res.status);
  }

  let data: { answers?: unknown; usage?: Record<string, number>; model?: string };
  try {
    data = await res.json();
  } catch (err) {
    console.error("[jev-route] TypeSafe returned invalid JSON", err);
    throw new UpstreamError(TYPESAFE.name, res.status);
  }
  console.log("TypeSafe response.model:", data.model);

  const answers: Record<string, TypeSafeAnswer> = {};
  for (const a of Array.isArray(data.answers) ? data.answers : []) {
    if (a && typeof a.id === "string") answers[a.id] = a;
  }

  return {
    answers,
    usage: data.usage ?? {},
    model: data.model ?? MODEL,
  };
}

async function routeWithJev(
  db: SupabaseClient,
  userQuestion: string,
  schema: SchemaTable[],
): Promise<RouteResponse> {
  const started = performance.now();

  const state = {
    user_question: userQuestion,
    schema: Object.fromEntries(
      schema.map((t) => [
        t.table,
        t.columns.map((c) => ({
          column: c.column,
          type: c.type,
          samples: (c.samples ?? []).slice(0, 3),
        })),
      ]),
    ),
  };

  const routingQs = buildQuestions(schema);
  const colQs = buildColumnQuestions(schema, schema.map((t) => t.table));

  let answers: Record<string, TypeSafeAnswer> = {};
  let usage: Record<string, number> = {};

  // One request with everything; fall back to split on size rejection. Each
  // split request is counted separately.
  try {
    const r = await callTypeSafe(db, [...routingQs, ...colQs], state);
    answers = r.answers;
    usage = r.usage;
  } catch (err) {
    if (!(err instanceof UpstreamError && err.status === 413) || colQs.length === 0) throw err;
    const r1 = await callTypeSafe(db, routingQs, state);
    const r2 = await callTypeSafe(db, colQs, state);
    answers = { ...r1.answers, ...r2.answers };
    usage = {
      input_tokens: (Number(r1.usage.input_tokens) || 0) + (Number(r2.usage.input_tokens) || 0),
    };
  }

  const latencyMs = Math.round(performance.now() - started);
  const inputTokens = Number(usage.input_tokens) || 0;
  const costUsd = (inputTokens * INPUT_COST_PER_MILLION) / 1_000_000;

  return {
    answers,
    model: MODEL,
    usage,
    latency_ms: latencyMs,
    input_tokens: inputTokens,
    cost_usd: Number(costUsd.toFixed(8)),
  };
}

