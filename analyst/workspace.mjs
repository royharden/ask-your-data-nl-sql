import { Worker } from 'node:worker_threads';

export const fixture = [
  ['East', 'paid', 450], ['West', 'paid', 750], ['East', 'paid', 450],
  ['East', 'pending', 1000], ['West', 'cancelled', 500],
];
export const schema = [{ table: 'orders', columns: [
  { column: 'region', type: 'text' }, { column: 'cents', type: 'integer' },
  { column: 'status', type: 'text' },
] }];

function execute(rows, sql, timeout) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./read.mjs', import.meta.url), {
      workerData: {rows, sql}, env: {},
    });
    let done = false;
    function finish(message) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      void worker.terminate();
      if (message.error) reject(new Error(message.error));
      else resolve(message.rows);
    }
    const timer = setTimeout(() => finish({error:'timeout'}), timeout);
    worker.once('message', finish);
    worker.once('error', () => finish({error:'worker failed'}));
    worker.once('exit', () => finish({error:'worker exited'}));
  });
}

// Trusted local host supplies the model and retains the unforgeable owner token.
export function workspace(generate, timeout = 5000) {
  const owner = Symbol();
  let rows;
  const history = [];
  let remaining = 32;
  function authorize(token) {
    if (token !== owner) throw new Error('denied');
  }
  const api = {
    load(token, data) {
      authorize(token);
      if (rows || !Array.isArray(data) || !data.length || data.length > 100 ||
          !data.every(r => Array.isArray(r) && r.length === 3 &&
            ['East','West'].includes(r[0]) && ['paid','pending','cancelled'].includes(r[1]) &&
            Number.isSafeInteger(r[2]) && r[2] >= 0 && r[2] <= 1000000))
        throw new Error('fixture refused');
      rows = structuredClone(data);
    },
    inspect(token) {
      authorize(token);
      return structuredClone({schema, sample: rows?.slice(0,2), history, remaining});
    },
    async ask(token, question) {
      authorize(token);
      if (!rows || typeof question !== 'string' || !question.trim() || question.length > 200)
        throw new Error('invalid request');
      if (!remaining) throw new Error('budget exhausted');
      remaining--;
      const start = performance.now();
      const sql = generate(question, structuredClone(schema));
      const modelMs = performance.now() - start;
      if (typeof sql !== 'string' || sql.length > 512) throw new Error('refused');
      const answer = await execute(rows, sql, timeout);
      const result = {question, sql, answer, modelMs, elapsedMs: performance.now()-start, apiUSD: 0};
      history.push(structuredClone(result));
      return result;
    },
  };
  return {owner, api};
}
