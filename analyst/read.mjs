import { parentPort, workerData } from 'node:worker_threads';
import { DatabaseSync, constants as c } from 'node:sqlite';
import { checkReadOnlySql } from '../supabase/functions/_shared/readonlySql.ts';

// Keep the SQLite language narrower than the shared Postgres preflight.
// No joins, subqueries, comments, expressions, aliases supplied by users or escapes.
const query = /^select (?:region, )?(?:cents|(?:sum\(cents\)|max\(cents\)|count\(\*\)) as total) from orders(?: where status = '(?:paid|pending|cancelled)')?(?: group by region)?(?: order by (?:region|cents|total)(?: desc| asc)?)?(?: limit (?:[1-9]|10|20))?$/i;

function read({rows, sql}) {
  if (checkReadOnlySql(sql) || !query.test(sql.replace(/\s+/g,' ').trim()))
    throw new Error('blocked');
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('CREATE TABLE orders(region TEXT, status TEXT, cents INTEGER) STRICT');
    const insert = db.prepare('INSERT INTO orders VALUES (?,?,?)');
    for (const row of rows) insert.run(...row);
    db.exec('PRAGMA query_only=ON');
    db.setAuthorizer((action, table, name) => {
      if (action === c.SQLITE_SELECT ||
          (action === c.SQLITE_READ && table === 'orders') ||
          (action === c.SQLITE_FUNCTION && ['count','max','sum'].includes(name))) return c.SQLITE_OK;
      return c.SQLITE_DENY;
    });
    // The legacy mock can ask for 20. Independently cap every output at 10.
    return db.prepare('SELECT * FROM (' + sql + ') LIMIT 10').all();
  } finally {
    db.close();
  }
}

try {
  parentPort.postMessage({rows:read(workerData)});
} catch (err) {
  parentPort.postMessage({error:err.message === 'blocked' ? 'blocked' : 'execution failed'});
}
