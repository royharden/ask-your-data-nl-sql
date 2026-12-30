// Render a self-contained offline walkthrough from a recorded evaluation.
import {readFileSync, writeFileSync} from 'node:fs';
const here = name => new URL(name, import.meta.url);
const {model, baseline, trap, metrics} = JSON.parse(readFileSync(here('results.json')));
const escape = s => String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
function trace(row, label) {
  return `<section><h3>${label}</h3><code>${escape(row.sql ?? row.error)}</code><pre>${escape(JSON.stringify(row.answer ?? null,null,2))}</pre></section>`;
}
const cases = model.map((row, i) => `
<input type="radio" name="case" id="q${i}" ${i===0?'checked':''}>
<label for="q${i}"><span>0${i+1}</span>${escape(row.question)}</label>
<article>
  <small>CASE 0${i+1} &nbsp; / &nbsp; ${row.exact?'EXACT MATCH':'MISMATCH'}</small>
  <h2>${escape(row.question)}</h2>
  <p>${row.elapsedMs.toFixed(1)} ms total &nbsp; · &nbsp; ${row.modelMs?.toFixed(3) ?? 'unavailable'} ms model &nbsp; · &nbsp; $0 API</p>
  ${trace(row,'Generated SQL and answer')}
  <p>Expected &nbsp; ${escape(JSON.stringify(row.expected))}</p>
${i===0?'<aside>Counting pending and cancelled orders adds $15.00. Both queries run, but only paid orders count as revenue.</aside>'+trace(trap,'Wrong total · missing payment filter'):''}
  <details><summary>Compare the original mock</summary>${trace(baseline[i],'Grouped sum')}</details>
</article>`).join('');
writeFileSync(here('demo.html'), `<!doctype html><html lang="en"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Ask Your Data | Recorded evaluation</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f6f5ef;color:#162e31;font:16px/1.45 system-ui}
main{max-width:1140px;margin:auto;padding:36px}small,span,h3{font:600 13px monospace;letter-spacing:.08em;color:#146858}
h1,h2{font-family:Georgia,serif;font-weight:400;line-height:1.1;margin:12px 0}h1{font-size:48px}h2{font-size:34px}
p{color:#53666a;margin:10px 0 18px}nav{position:relative;margin-top:32px;min-height:760px}
input{position:absolute;opacity:0}label{display:flex;width:36%;padding:17px 8px;border-top:1px solid #c9d4cf;cursor:pointer;gap:14px;align-items:center}
input:focus-visible+label{outline:3px solid orange}label:hover{background:#e5ebe6}input:checked+label{background:#15483f;color:white}
input:checked+label span{color:#9ceac1}article{display:none;background:white;padding:26px 30px;border:1px solid #d6ded9}
input:checked+label+article{display:block;position:absolute;top:0;right:0;width:61%}
code,pre{white-space:pre-wrap;overflow-wrap:anywhere;font:15px/1.5 monospace}pre{margin:8px 0;background:#edf5f0;padding:10px 16px}
h3{text-transform:uppercase;margin:18px 0 8px}aside{background:#fff1d7;padding:12px 16px;border-left:4px solid #bd7417}
summary{cursor:pointer;margin-top:20px;color:#146858}
@media(max-width:760px){main{padding:18px}label,input:checked+label+article{position:static;width:100%}article{padding:15px}}
</style><main><small>ASK YOUR DATA &nbsp; / &nbsp; RECORDED RUN</small>
<h1>Which orders count?</h1>
<p>${metrics.model.exact}/${metrics.model.n} exact answers &nbsp; · &nbsp; ${metrics.blocked}/${metrics.unsafe} unsafe statements blocked &nbsp; · &nbsp; Five synthetic orders in cents</p>
<nav aria-label="Choose a question">${cases}</nav></main></html>`);
