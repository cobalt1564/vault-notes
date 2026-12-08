// The relay on Vercel. Notes are kept in Upstash Redis through its REST interface; the Vercel storage
// integration provides the address and token. Everything else is in ../core.js.
import { makeRelay } from '../core.js';

const cfg = () => ({
  url: (process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || '').replace(/\/+$/, ''),
  token: process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || '',
});
const store = {
  async run({ get, put, del }) {
    const { url, token } = cfg(), commands = [];
    if (get.length) commands.push(['MGET', ...get.map(k => 'vn:' + k)]);
    for (const p of put) commands.push(['SET', 'vn:' + p.k, p.v, 'EX', p.ttl]);
    if (del.length) commands.push(['DEL', ...del.map(k => 'vn:' + k)]);
    const r = await fetch(url + '/pipeline', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(commands) });
    if (!r.ok) throw new Error('store answered ' + r.status);
    const out = await r.json();
    if (!Array.isArray(out) || out.some(x => x && x.error)) throw new Error('store refused a command');
    return get.length ? out[0].result || [] : [];
  },
};
const relay = makeRelay({
  store,
  origins: () => (process.env.ALLOW_ORIGIN || 'https://cobalt1564.github.io').split(',').map(s => s.trim()).filter(Boolean),
  ready: () => { const c = cfg(); return !!(c.url && c.token); },
});
export default { fetch: request => relay(request) };
