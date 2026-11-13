import { runJourney } from "./journey-core.ts";

const dir = process.argv[2];
const question = process.argv[3];
if (!dir || !question) {
  console.error("usage: run-journey.ts <dir> <question>");
  process.exit(2);
}
const view = runJourney(dir, question);
const stable = {
  question: view.question,
  decision: view.decision,
  reason: view.reason,
  refused: view.refused,
  sql: view.sql,
  rows: view.rows,
  explanation: view.explanation,
  mocked: view.mocked,
};
process.stdout.write(JSON.stringify(stable));
