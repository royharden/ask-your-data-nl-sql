import { readRecord } from "./journey-core.ts";

const dir = process.argv[2];
const questionId = process.argv[3];
if (!dir || !questionId) {
  console.error("usage: read-record.ts <dir> <questionId>");
  process.exit(2);
}
process.stdout.write(JSON.stringify(readRecord(dir, questionId)));
