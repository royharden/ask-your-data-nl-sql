# Ask Your Data

An analyst reconciling sales needs to know which orders count. A query that sums every order reports **$31.50**. The paid orders total **$16.50**. Both statements run successfully. This offline exercise makes the payment filter, the returned rows and the expected answer inspectable.

## Try it

Use Node 24.22.1 with built-in SQLite. From this directory, run the synthetic demonstration with no installation, account or network access.

```sh
node analyst/demo.mjs
```

Open [the recorded walkthrough](analyst/demo.html) locally to switch questions and compare the original mock. For a single question run the following command.

```sh
node analyst/demo.mjs "Revenue by region"
```

```sql
SELECT region, SUM(cents) AS total FROM orders WHERE status = 'paid' GROUP BY region ORDER BY region LIMIT 10
```

| Region | Paid cents |
|---|---:|
| East | 900 |
| West | 750 |

Try “How many pending orders?” or “List the amounts of paid orders”. A result is a table of integer cents or counts. Check the SQL before relying on it. A refused question exits with code 1.

## What runs

1. The local process mints an owner capability for an in-memory workspace. The owner loads five synthetic orders once. Only that capability can load, inspect samples, ask questions or retrieve history. Never expose the factory or capability to an untrusted caller.
2. A small [exemplar model](analyst/model.mjs) compares word sets by cosine similarity and composes SQL from aggregate, status and grouping fragments. Revenue means paid sales. This is constrained local inference with hand-authored examples. It makes no hosted LLM calls.
3. The [worker](analyst/read.mjs) applies the existing product’s [SQL preflight](supabase/functions/_shared/readonlySql.ts) and a narrower single-table grammar. It creates a fresh SQLite fixture, switches to query-only mode, authorizes reads of orders and three aggregate functions, and caps output at ten rows. The caller terminates the worker after five seconds. No persistent database writes occur.
4. The [evaluation](analyst/demo.mjs) checks typed rows against [labels](analyst/labels.json), including duplicate amounts, column names and array order. The baseline uses this product’s unchanged [mock writer](supabase/functions/_shared/mockSql.ts) with the same schema and runner. It groups all orders by region for every question.

## Measured results

One sequential run on Windows, Node 24.22.1, five orders, fresh worker per query. Model source SHA-256 starts with `e155ef854e97b3db` using LF line endings. The eight questions were fixed before implementation and visible during development. Treat them as regression checks. See [per-request SQL, timings, expected and actual rows](analyst/results.json).

| Run | Exact answers | Allowed requests rejected | Timeouts |
|---|---:|---:|---:|
| Original grouped-sum mock | 0/8 | 0/8 | 0/8 |
| Local model | 8/8 | 0/8 | 0/8 |
| Unsafe SQL injected at the generator boundary | — | — | 0/12 |

The guard blocked 12/12 unsafe probes. A separate deliberately incorrect sum executed and failed comparison as intended. The missing filter included 1,000 pending and 500 cancelled cents. Average generation took 0.13 ms and end-to-end time averaged 57.45 ms (52.69–65.37 ms), including worker startup. External API cost was $0 per request. Local hardware and electricity were unmetered. These measurements say nothing about hosted latency or pricing.

Three additional questions labelled independently after the model was frozen matched 3/3 on first evaluation and again after a separate “total number” wording fix, with zero refusals and zero timeouts. Run `node analyst/holdout.mjs` to repeat the [separate check](analyst/holdout.json). These small samples do not measure performance on arbitrary questions.

## Limits and operations

- Use synthetic data only. The local process is trusted. A capability authenticates access inside this process, with no remote login, durable tenant identity or cross-process quota. Each workspace accepts up to 100 constrained rows, 200 characters per question and 32 generation attempts, including refusals. Each run starts fresh.
- The vocabulary covers totals, counts, maxima, lists and regional breakdowns. Dates, top-N rankings, joins and combined statuses are unsupported. The parser can still misunderstand combinations of familiar words. Two early failures silently ignored mixed statuses and a requested ranking. Both now produce refusals. Results stop at ten rows, so a long list may be incomplete.
- The earlier React and Supabase application remains separate. Its optional Jev router and LLM writer were not exercised. Shared uploads, global reads and privileged service access lack verified per-user isolation. Keep that path offline. An anonymous project key does not establish ownership. Do not deploy or connect real data.
- Run `node --test analyst/security.test.mjs` for ownership, limits, deadlines, interpretation and error handling. The demo fails below 7/8 exact, on any unsafe probe escaping the guard, any allowed refusal or timeout, or an undetected wrong total. Investigate mismatches against the labels before changing examples.
- To extend the fixture, update [workspace.mjs](analyst/workspace.mjs), expected rows, the model and the worker grammar together. To refresh the report, set the REPORT environment variable to json, redirect the demo output to analyst/results.json as UTF-8, then run `node analyst/report.mjs`. Clear REPORT for the console display.
- On timeout, exit and restart with the bundled fixture. No automatic retries or paid fallback. For rollback use the prior revision in a separate checkout and keep the hosted path disabled. No migration or cleanup is required.
