// Keyword mock of the TypeSafe router. jev-route uses this when TYPESAFE_API_KEY is absent.
import type { SchemaTable } from "./schema.ts";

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

const MAX_COLUMNS = 40;

function columnQuestions(tables: SchemaTable[]): { id: string }[] {
  const qs: { id: string }[] = [];
  let count = 0;
  for (const t of tables) {
    for (const c of t.columns) {
      if (count >= MAX_COLUMNS) break;
      qs.push({ id: `col__${t.table}__${c.column}` });
      count++;
    }
  }
  return qs;
}

// ---------- mock router (no TYPESAFE_API_KEY) ----------

const STOP_PARTS = new Set(["id", "at", "on", "of", "the", "and", "usd"]);
const REVENUE_WORDS = new Set(["revenue", "sale", "sold", "spend", "spent", "money", "earn", "earned"]);
const TIME_WORDS = new Set([
  "trend", "month", "monthly", "week", "weekly", "day", "daily", "year", "yearly", "quarter", "date", "when", "time",
]);
const AMBIGUOUS_WORDS = new Set([
  "best", "worst", "top", "good", "bad", "popular", "performing", "busiest", "important", "interesting",
]);
const METRIC_WORDS = new Set([
  "revenue", "sale", "count", "number", "average", "avg", "total", "sum", "quantity", "price", "many", "much",
  "most", "highest", "lowest", "size",
]);

function stem(w: string): string {
  if (w.length > 4 && w.endsWith("ies")) return `${w.slice(0, -3)}y`;
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
  return w;
}

function words(s: string): string[] {
  return (s.toLowerCase().match(/[a-z][a-z0-9]*/g) ?? []).map(stem);
}

function nameParts(name: string): string[] {
  return name
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((p) => p.length >= 3 && !STOP_PARTS.has(p))
    .map(stem);
}

// Keyword heuristics shaped like a TypeSafe response so the routing policy,
// Jev panel and the rest of the pipeline work without a TypeSafe key.
export function mockRoute(question: string, schema: SchemaTable[]): RouteResponse {
  const started = performance.now();
  const q = new Set(words(question));
  const revenueAsked = [...q].some((w) => REVENUE_WORDS.has(w));
  const timeAsked = [...q].some((w) => TIME_WORDS.has(w) || /^q[1-4]$/.test(w));

  // Table name hit 3, column name hit 1, revenue/time synonym hit 0.5. Key
  // columns are not matched by name (route() always keeps them).
  const scores = new Map<string, number>();
  const hitCols = new Set<string>();
  for (const t of schema) {
    let score = nameParts(t.table.split(".")[1] ?? t.table).some((p) => q.has(p)) ? 3 : 0;
    for (const c of t.columns) {
      const isKey = /(^|_)id$/i.test(c.column);
      const nameHit = !isKey && nameParts(c.column).some((p) => q.has(p));
      const synonymHit =
        (revenueAsked && /price|amount|revenue|total|quantity|sales|cost/i.test(c.column)) ||
        (timeAsked && /date|time/i.test(c.type));
      if (nameHit || synonymHit) {
        score += nameHit ? 1 : 0.5;
        hitCols.add(`${t.table}.${c.column}`);
      }
    }
    scores.set(t.table, score);
  }

  const matched = [...scores.entries()].filter(([, s]) => s >= 1);
  const answers: Record<string, TypeSafeAnswer> = {};
  answers.answerable = { noul: matched.length ? 0.86 : 0.12 };

  if (matched.length) {
    // Squared scores keep a clear winner confident as more tables are uploaded.
    const weight = (s: number) => s * s + 0.05;
    const total = [...scores.values()].reduce((sum, s) => sum + weight(s), 0);
    const probabilities = Object.fromEntries(
      [...scores.entries()].map(([t, s]) => [t, Number((weight(s) / total).toFixed(3))]),
    );
    const [choice] = matched.sort((a, b) => b[1] - a[1])[0];
    answers.table = { choice, confidence: probabilities[choice], probabilities };
  } else {
    answers.table = { choice: "uncertain", confidence: 0, probabilities: {} };
  }

  answers.needs_join = { noul: matched.length >= 2 ? 0.8 : 0.15 };
  const vague = [...q].some((w) => AMBIGUOUS_WORDS.has(w)) && ![...q].some((w) => METRIC_WORDS.has(w));
  answers.ambiguous = { noul: vague ? 0.75 : 0.2 };

  for (const cq of columnQuestions(schema)) {
    const [, table, ...rest] = cq.id.split("__");
    const column = rest.join("__");
    answers[cq.id] = {
      noul: hitCols.has(`${table}.${column}`) ? 0.92 : /(^|_)id$/i.test(column) ? 0.5 : 0.55,
    };
  }

  return {
    answers,
    model: "mock",
    usage: { input_tokens: 0 },
    latency_ms: Math.round(performance.now() - started),
    input_tokens: 0,
    cost_usd: 0,
    mocked: true,
  };
}
