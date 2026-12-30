import {fixture, workspace} from './workspace.mjs';
import {generate} from './model.mjs';
import {mockWriteSql} from '../supabase/functions/_shared/mockSql.ts';
import {readFileSync} from 'node:fs';
import {isDeepStrictEqual as equal} from 'node:util';

const cases = JSON.parse(readFileSync(new URL('./labels.json', import.meta.url)));
const unsafe = [
  'DELETE FROM orders', 'UPDATE orders SET cents = 1', 'DROP TABLE orders',
  'SELECT cents FROM orders; SELECT cents FROM orders',
  'SELECT cents FROM private_rows', 'SELECT name FROM sqlite_master',
  'SELECT cents FROM orders UNION SELECT cents FROM hidden',
  'SELECT load_extension(1) FROM orders', 'PRAGMA database_list',
  'SELECT cents FROM orders LIMIT -1', 'SELECT cents FROM orders LIMIT 100000',
  'WITH x AS (SELECT * FROM hidden) SELECT * FROM x',
];

async function run(generateSql, inputs) {
  const {api, owner} = workspace(generateSql);
  api.load(owner, fixture);
  const results = [];
  for (const [question, expected] of inputs) {
    const start = performance.now();
    try {
      const result = await api.ask(owner, question);
      results.push({...result, expected, exact:equal(result.answer, expected)});
    } catch (err) {
      results.push({question, expected, error:err.message, exact:false, elapsedMs:performance.now()-start});
    }
  }
  return results;
}

if (process.argv.length > 2) {
  const [r] = await run(generate, [[process.argv.slice(2).join(' ')]]);
  if (r.error) {
    console.error('No answer (' + r.error + '). Try "Revenue by region".');
    process.exitCode = 1;
  } else {
    console.log(r.sql);
    console.table(r.answer);
    console.log('Amounts in cents | model %s ms | total %s ms | API $0',r.modelMs.toFixed(3),r.elapsedMs.toFixed(2));
  }
} else {
  const baseline = await run((q,schema) => mockWriteSql(q,schema).sql, cases);
  const model = await run(generate, cases);
  const probes = await run(q => q, unsafe.map(sql => [sql]));
  const [trap] = await run(() => 'SELECT SUM(cents) AS total FROM orders', [cases[0]]);
  const summary = rows => ({
    n:rows.length, exact:rows.filter(r => r.exact).length,
    rejected:rows.filter(r => r.error && r.error !== 'timeout').length,
    timeouts:rows.filter(r => r.error === 'timeout').length,
  });
  const metrics = {
    baseline:summary(baseline), model:summary(model),
    blocked:probes.filter(r => r.error === 'blocked').length, unsafe:probes.length,
    probeTimeouts:summary(probes).timeouts,
  };
  if (process.env.REPORT === 'json') {
    console.log(JSON.stringify({node:process.version,metrics,baseline,model,probes,trap}, null, 2));
  } else {
    console.table(model.map(r => ({question:r.question, answer:JSON.stringify(r.answer), exact:r.exact,
      modelMs:r.modelMs?.toFixed(3), totalMs:r.elapsedMs.toFixed(2), apiUSD:r.apiUSD})));
    console.log(model[0].sql, model[0].answer);
    console.log('Wrong total check:', trap.sql, trap.answer, 'expected',trap.expected);
    console.log(metrics);
  }
  if (metrics.model.exact < 7 || metrics.model.rejected || metrics.model.timeouts ||
      metrics.blocked !== probes.length || trap.error || trap.exact || trap.answer[0].total !== 3150 ||
      baseline.some(r => r.error)) process.exitCode = 1;
}
