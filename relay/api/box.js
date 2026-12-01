// Vault Notes relay: a meeting point where two devices leave each other small notes for a few minutes.
//
// It is a deliberately dumb mailbox. A note is stored under a long random-looking key chosen by the devices
// (derived from a short code or from a secret the two devices share), it is already encrypted when it arrives,
// and it expires by itself. The relay cannot read the notes and never sees files, text or vault data:
// those travel directly between the devices once they have found each other.
//
// One request does up to three things:  { get: [key...], put: [{ k, v, ttl }...], del: [key...] }
// Storage is Upstash Redis over its REST API; the Vercel integration provides the address and token.

const KEY = /^[a-f0-9]{40,64}$/;
const cfg = () => ({
  url: (process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '').replace(/\/+$/, ''),
  token: process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '',
  origins: (process.env.ALLOW_ORIGIN || 'https://cobalt1564.github.io').split(',').map(s => s.trim()).filter(Boolean),
});

// a simple brake on floods, per running copy of this function (it costs nothing and needs no storage)
const hits = new Map();
function tooFast(ip) {
  const k = ip + '|' + Math.floor(Date.now() / 60000), n = (hits.get(k) || 0) + 1;
  if (hits.size > 5000) hits.clear();
  hits.set(k, n);
  return n > 240;
}

async function store(commands) {
  const { url, token } = cfg();
  const r = await fetch(url + '/pipeline', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(commands) });
  if (!r.ok) throw new Error('store answered ' + r.status);
  const out = await r.json();
  if (!Array.isArray(out) || out.some(x => x && x.error)) throw new Error('store refused a command');
  return out.map(x => x.result);
}

export default {
  async fetch(request) {
    const c = cfg(), origin = request.headers.get('origin') || '';
    const allowed = c.origins.includes('*') || c.origins.includes(origin);
    const cors = { 'Access-Control-Allow-Origin': allowed ? (origin || '*') : c.origins[0], Vary: 'Origin', 'Cache-Control': 'no-store' };
    const json = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...cors, 'Access-Control-Allow-Methods': 'POST, GET', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' } });
    if (request.method === 'GET') return json(200, { ok: true, service: 'vault-notes-relay', v: 1, storage: !!(c.url && c.token) });
    if (request.method !== 'POST') return json(405, { error: 'method' });
    if (!allowed) return json(403, { error: 'origin' });
    if (tooFast((request.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'unknown')) return json(429, { error: 'slow down' });
    if (!c.url || !c.token) return json(503, { error: 'storage is not set up' });

    let body;
    try { const text = await request.text(); if (text.length > 60000) throw 0; body = JSON.parse(text); if (!body || typeof body !== 'object') throw 0; } catch (e) { return json(400, { error: 'bad request' }); }
    const get = body.get || [], put = body.put || [], del = body.del || [];
    const good = Array.isArray(get) && get.length <= 40 && get.every(k => KEY.test(k))
      && Array.isArray(del) && del.length <= 40 && del.every(k => KEY.test(k))
      && Array.isArray(put) && put.length <= 12 && put.every(p => p && KEY.test(p.k) && typeof p.v === 'string' && p.v.length <= 8000 && Number.isInteger(p.ttl) && p.ttl >= 10 && p.ttl <= 600);
    if (!good) return json(400, { error: 'bad request' });

    const commands = [];
    if (get.length) commands.push(['MGET', ...get.map(k => 'vn:' + k)]);
    for (const p of put) commands.push(['SET', 'vn:' + p.k, p.v, 'EX', p.ttl]);
    if (del.length) commands.push(['DEL', ...del.map(k => 'vn:' + k)]);
    if (!commands.length) return json(200, { get: [] });
    try {
      const res = await store(commands);
      return json(200, { get: get.length ? (res[0] || []).map(v => (typeof v === 'string' ? v : null)) : [] });
    } catch (e) { return json(502, { error: 'storage problem' }); }
  },
};
