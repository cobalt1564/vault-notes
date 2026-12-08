// Where the Cloudflare version of the relay keeps its notes: one small table inside a Durable Object's built-in database.
// `sql` is the Durable Object's SQL interface: sql.exec(query, ...values) gives a cursor with .toArray().
export function boxSetup(sql) {
  sql.exec('CREATE TABLE IF NOT EXISTS box (k TEXT PRIMARY KEY, v TEXT NOT NULL, until INTEGER NOT NULL)');
}
// Does one request's worth of work and returns the values asked for, in order (null where there is none).
// Notes past their time are cleared first, so nothing stale is ever handed out and the table stays small.
export function boxRun(sql, { get = [], put = [], del = [] }, now = Date.now()) {
  sql.exec('DELETE FROM box WHERE until <= ?', now);
  const values = get.map(k => { const rows = sql.exec('SELECT v FROM box WHERE k = ?', k).toArray(); return rows.length ? rows[0].v : null; });
  for (const p of put) sql.exec('INSERT OR REPLACE INTO box (k, v, until) VALUES (?, ?, ?)', p.k, p.v, now + p.ttl * 1000);
  for (const k of del) sql.exec('DELETE FROM box WHERE k = ?', k);
  return values;
}
