// The relay service on its own, with a stand-in for its storage (Upstash's REST interface is simulated, not the real service).
const assert = require('assert');
const path = require('path');

function fakeStore() {
  const data = new Map(); let now = 0, calls = 0; const seen = [];
  const live = k => { const e = data.get(k); if (e && e.until <= now) data.delete(k); return data.get(k); };
  const run = c => {
    seen.push(c[0]);
    if (c[0] === 'MGET') return c.slice(1).map(k => (live(k) ? live(k).v : null));
    if (c[0] === 'SET') { assert.strictEqual(c[3], 'EX'); data.set(c[1], { v: c[2], until: now + c[4] * 1000 }); return 'OK'; }
    if (c[0] === 'DEL') { let n = 0; for (const k of c.slice(1)) if (data.delete(k)) n++; return n; }
    throw new Error('unexpected command ' + c[0]);
  };
  const fetch = async (url, init) => {
    calls++;
    if (url !== 'https://store.test/pipeline' || init.headers.Authorization !== 'Bearer tok') return new Response('no', { status: 401 });
    return Response.json(JSON.parse(init.body).map(c => ({ result: run(c) })));
  };
  return { data, fetch, seen, advance: ms => { now += ms; }, get calls() { return calls; } };
}
const K = n => n.toString(16).padStart(48, 'a');

(async () => {
  const store = fakeStore(); global.fetch = store.fetch;
  process.env.UPSTASH_REDIS_REST_URL = 'https://store.test/'; process.env.UPSTASH_REDIS_REST_TOKEN = 'tok'; delete process.env.ALLOW_ORIGIN;
  const relay = (await import(path.join(__dirname, 'relay', 'api', 'box.js'))).default;
  const HOME = 'https://cobalt1564.github.io';
  const call = async (body, opts = {}) => { const r = await relay.fetch(new Request('https://relay.test/api/box', { method: opts.method || 'POST', headers: { origin: opts.origin === undefined ? HOME : opts.origin, 'x-forwarded-for': opts.ip || '1.1.1.1', 'content-type': 'text/plain' }, body: opts.method === 'GET' || opts.method === 'OPTIONS' ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) })); return { status: r.status, headers: r.headers, json: r.status === 204 ? null : await r.json() }; };

  // health check and browser permissions
  let r = await call(null, { method: 'GET' }); assert.deepStrictEqual(r.json, { ok: true, service: 'vault-notes-relay', v: 1, storage: true }); assert.strictEqual(r.headers.get('cache-control'), 'no-store');
  r = await call(null, { method: 'OPTIONS' }); assert.strictEqual(r.status, 204); assert.strictEqual(r.headers.get('access-control-allow-origin'), HOME);
  r = await call({ get: [K(1)] }, { origin: 'https://evil.example' }); assert.strictEqual(r.status, 403); assert.strictEqual(r.headers.get('access-control-allow-origin'), HOME, 'another site is not given permission to read the reply');
  assert.strictEqual(store.calls, 0, 'refused requests never reach storage');

  // leave a note, read it, remove it
  r = await call({ put: [{ k: K(1), v: 'sealed-note', ttl: 60 }] }); assert.deepStrictEqual(r.json, { get: [] });
  r = await call({ get: [K(1), K(2)] }); assert.deepStrictEqual(r.json, { get: ['sealed-note', null] });
  assert([...store.data.keys()].every(k => k.startsWith('vn:')));
  r = await call({ get: [K(1)], put: [{ k: K(2), v: 'two', ttl: 10 }], del: [K(1)] }); assert.deepStrictEqual(r.json, { get: ['sealed-note'] });
  r = await call({ get: [K(1), K(2)] }); assert.deepStrictEqual(r.json, { get: [null, 'two'] });
  // notes run out by themselves
  store.advance(9000); assert.deepStrictEqual((await call({ get: [K(2)] })).json, { get: ['two'] });
  store.advance(2000); assert.deepStrictEqual((await call({ get: [K(2)] })).json, { get: [null] });
  assert.deepStrictEqual((await call({})).json, { get: [] });

  // anything outside the narrow shape is refused before storage is touched
  const before = store.calls;
  for (const bad of ['not json', '[]'.repeat(40000), { get: ['short'] }, { get: ['../../etc/passwd'.padEnd(48, 'a')] }, { get: [K(1).toUpperCase()] }, { get: Array(41).fill(K(1)) }, { put: [{ k: K(1), v: 'x', ttl: 601 }] }, { put: [{ k: K(1), v: 'x', ttl: 5 }] },
    { put: [{ k: K(1), v: 'x'.repeat(8001), ttl: 60 }] }, { put: [{ k: K(1), v: 5, ttl: 60 }] }, { put: Array(13).fill({ k: K(1), v: 'x', ttl: 60 }) }, { put: [{ k: K(1), v: 'x', ttl: 60.5 }] }, { del: 'all' }, { get: [K(1) + '\n*'] }])
    assert.strictEqual((await call(bad)).status, 400, 'should refuse: ' + JSON.stringify(bad).slice(0, 60));
  assert.strictEqual(store.calls, before); assert(store.seen.every(c => ['MGET', 'SET', 'DEL'].includes(c)), 'only three storage commands are ever sent');
  assert.strictEqual((await call({}, { method: 'PUT' })).status, 405);

  // a flood from one address is slowed, without affecting others
  let limited = 0; for (let i = 0; i < 260; i++) if ((await call({ get: [K(3)] }, { ip: '9.9.9.9' })).status === 429) limited++;
  assert(limited >= 15 && limited <= 25, 'limited ' + limited); assert.strictEqual((await call({ get: [K(3)] }, { ip: '8.8.8.8' })).status, 200);

  // storage trouble and missing settings are reported plainly, with no details leaked
  global.fetch = async () => new Response('boom', { status: 500 }); r = await call({ get: [K(1)] }, { ip: '7.7.7.7' }); assert.strictEqual(r.status, 502); assert.deepStrictEqual(r.json, { error: 'storage problem' });
  delete process.env.UPSTASH_REDIS_REST_URL; r = await call({ get: [K(1)] }, { ip: '7.7.7.7' }); assert.strictEqual(r.status, 503);
  assert.strictEqual((await call(null, { method: 'GET' })).json.storage, false);
  process.env.KV_REST_API_URL = 'https://store.test'; process.env.KV_REST_API_TOKEN = 'tok'; delete process.env.UPSTASH_REDIS_REST_TOKEN; global.fetch = store.fetch;
  assert.strictEqual((await call({ put: [{ k: K(5), v: 'alt names', ttl: 30 }], get: [K(5)] }, { ip: '7.7.7.7' })).status, 200, 'the older setting names work too');
  process.env.ALLOW_ORIGIN = 'https://a.example, https://b.example'; assert.strictEqual((await call({ get: [K(5)] }, { origin: 'https://b.example', ip: '6.6.6.6' })).status, 200); assert.strictEqual((await call({ get: [K(5)] }, { ip: '6.6.6.6' })).status, 403);

  console.log('ALL RELAY-SERVICE TESTS PASSED');
})().catch(e => { console.error('RELAY TEST FAIL:', e); process.exit(1); });
