import test from 'node:test';
import assert from 'node:assert/strict';
import {workspace, fixture} from './workspace.mjs';

const sql = 'SELECT cents FROM orders ORDER BY cents LIMIT 20';
test('anonymous and other workspace cannot load, sample, query or see history', async () => {
  const a = workspace(() => sql), b = workspace(() => sql);
  for (const invalid of [undefined, null, Symbol(), b.owner])
    assert.throws(() => a.api.load(invalid, fixture), /denied/);
  a.api.load(a.owner, fixture);
  b.api.load(b.owner, [['East','paid',1]]);
  const result = await a.api.ask(a.owner,'list');
  result.answer.length = 0;
  assert.equal(a.api.inspect(a.owner).history[0].answer.length,5);
  assert.deepEqual((await b.api.ask(b.owner,'list')).answer,[{cents:1}]);
  for (const invalid of [undefined, null, Symbol(), b.owner]) {
    assert.throws(() => a.api.inspect(invalid), /denied/);
    await assert.rejects(a.api.ask(invalid,'list'), /denied/);
  }
  assert.equal(a.api.inspect(a.owner).remaining,31);
});
test('storage, output, input and failed inference quotas', async () => {
  const {api,owner} = workspace(q => q === 'list' ? sql : null);
  const rows = Array(100).fill(fixture[0]);
  assert.throws(() => api.load(owner, [...rows,fixture[0]]));
  assert.throws(() => api.load(owner, [['East','paid',Infinity]]));
  api.load(owner, rows);
  assert.throws(() => api.load(owner, fixture));
  await assert.rejects(api.ask(owner,'x'.repeat(201)),/invalid/);
  assert.equal((await api.ask(owner,'list')).answer.length,10);
  for (let i=0;i<31;i++) await assert.rejects(api.ask(owner,'unknown'),/refused/);
  await assert.rejects(api.ask(owner,'list'),/budget/);
});
test('deadline discards the result', async () => {
  const {api,owner} = workspace(() => sql,1);
  api.load(owner,fixture);
  await assert.rejects(api.ask(owner,'list'),/timeout/);
  assert.deepEqual(api.inspect(owner).history,[]);
});


import {generate} from './model.mjs';

test('unsupported constraints must not silently disappear', async () => {
  const {api,owner} = workspace(generate);
  api.load(owner,fixture);
  for (const q of ['Count paid and pending orders', 'Count paid pending orders',
    'List the amounts of the two largest paid orders', 'Top 2 orders',
    'Revenue last month', 'Count orders in East', 'Revenue excluding cancelled orders',
    'Count orders over $100', 'Count orders by week', 'Pending revenue', 'Delete orders'])
    await assert.rejects(api.ask(owner,q), /refused/);
  assert.deepEqual(api.inspect(owner).history,[]);
});

test('additional independently suggested questions', async () => {
  const {api,owner} = workspace(generate);
  api.load(owner, fixture);
  for (const [q,answer] of [
    ['What is the total number of orders?', [{total:5}]],
    ['Number of void orders', [{total:1}]],
    ['Highest outstanding order value', [{total:1000}]],
    ['Sales receipts by region', [{region:'East',total:900},{region:'West',total:750}]],
  ]) assert.deepEqual((await api.ask(owner,q)).answer, answer);
});

test('execution failures do not count as policy denials', async () => {
  const {api,owner} = workspace(() => 'SELECT cents FROM orders ORDER BY total');
  api.load(owner,fixture);
  await assert.rejects(api.ask(owner,'bad column'), /execution failed/);
});
