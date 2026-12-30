import {workspace,fixture} from './workspace.mjs';
import {generate} from './model.mjs';
import {isDeepStrictEqual} from 'node:util';

const labels = [
  ['What is the total value of cancelled orders?', [{total:500}]],
  ['Count outstanding orders by region', [{region:'East',total:1}]],
  ['List the amounts of all orders', [450,450,500,750,1000].map(cents => ({cents}))],
];
const {api,owner} = workspace(generate);
api.load(owner,fixture);
const results = [];
for (const [question,expected] of labels) {
  try {
    const actual = await api.ask(owner,question);
    results.push({...actual,expected,exact:isDeepStrictEqual(actual.answer,expected)});
  } catch (err) {
    results.push({question,expected,exact:false,error:err.message});
  }
}
console.log(JSON.stringify(results,null,2));
if (results.some(r => !r.exact)) process.exitCode = 1;
