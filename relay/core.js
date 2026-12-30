// Vault Notes relay: a meeting point where two devices leave each other small notes for a few minutes.
//
// It is a deliberately dumb mailbox. A note is stored under a long random-looking key chosen by the devices
// (derived from a short code or from a secret the two devices share), it is already encrypted when it arrives,
// and it expires by itself. The relay cannot read the notes and never sees files, text or vault data:
// those travel directly between the devices once they have found each other.
//
// One request does up to three things:  { get: [key...], put: [{ k, v, ttl }...], del: [key...] }
// This file is the whole service apart from where the notes are kept; each host (Vercel, Deno Deploy) supplies that.

const KEY = /^[a-f0-9]{40,64}$/;

// store.run({ get, put, del }) resolves to the values for `get`, in order, with null where there is none.
// origins() lists the web addresses allowed to use the relay; ready() says whether storage is set up.
export function makeRelay({ store, origins, ready = () => true }) {
  // a simple brake on floods, per running copy of the service (it costs nothing and needs no storage)
  const hits = new Map();
  const tooFast = ip => {
    const k = ip + '|' + Math.floor(Date.now() / 60000), n = (hits.get(k) || 0) + 1;
    if (hits.size > 5000) hits.clear();
    hits.set(k, n);
    return n > 240;
  };
  return async function relay(request, ip) {
    const list = origins(), origin = request.headers.get('origin') || '';
    const allowed = list.includes('*') || list.includes(origin);
    const cors = { 'Access-Control-Allow-Origin': allowed ? (origin || '*') : list[0], Vary: 'Origin', 'Cache-Control': 'no-store' };
    const json = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...cors, 'Access-Control-Allow-Methods': 'POST, GET', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' } });
    if (request.method === 'GET') return json(200, { ok: true, service: 'vault-notes-relay', v: 1, storage: !!(await ready()) });
    if (request.method !== 'POST') return json(405, { error: 'method' });
    if (!allowed) return json(403, { error: 'origin' });
    if (tooFast(ip || (request.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'unknown')) return json(429, { error: 'slow down' });
    if (!(await ready())) return json(503, { error: 'storage is not set up' });

    let body;
    try { const text = await request.text(); if (text.length > 60000) throw 0; body = JSON.parse(text); if (!body || typeof body !== 'object') throw 0; } catch (e) { return json(400, { error: 'bad request' }); }
    const get = body.get || [], put = body.put || [], del = body.del || [];
    const good = Array.isArray(get) && get.length <= 40 && get.every(k => KEY.test(k))
      && Array.isArray(del) && del.length <= 40 && del.every(k => KEY.test(k))
      && Array.isArray(put) && put.length <= 12 && put.every(p => p && KEY.test(p.k) && typeof p.v === 'string' && p.v.length <= 8000 && Number.isInteger(p.ttl) && p.ttl >= 10 && p.ttl <= 600);
    if (!good) return json(400, { error: 'bad request' });
    if (!get.length && !put.length && !del.length) return json(200, { get: [], now: Date.now() });      // `now` lets a device notice that its clock is wrong
    try {
      const values = await store.run({ get, put, del });
      return json(200, { get: get.length ? get.map((_, i) => (typeof values[i] === 'string' ? values[i] : null)) : [], now: Date.now() });
    } catch (e) { return json(502, { error: 'storage problem' }); }
  };
}
