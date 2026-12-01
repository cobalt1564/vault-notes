// Small self-contained tools for the Tools tab. Nothing here touches vault keys or storage.
const Tools = (() => {
  const C = globalThis.crypto, subtle = C.subtle;
  // an integer in [0, max) with every value equally likely (plain "random % max" would favour small values)
  function pick(max) {
    const lim = Math.floor(0x100000000 / max) * max, b = new Uint32Array(1);
    for (;;) { C.getRandomValues(b); if (b[0] < lim) return b[0] % max; }
  }
  // random words from a list; bits = how many yes/no guesses an attacker who knows the method still faces
  function passphrase(list, n, o = {}) {
    const sep = o.sep === undefined ? ' ' : o.sep, words = [];
    for (let i = 0; i < n; i++) { const w = list[pick(list.length)]; words.push(o.capital ? w[0].toUpperCase() + w.slice(1) : w); }
    let bits = n * Math.log2(list.length);
    if (o.digit) { words.push(String(pick(100)).padStart(2, '0')); bits += Math.log2(100); }
    return { text: words.join(sep), bits };
  }
  const verdict = bits => bits < 50 ? 'Too easy to guess for anything important.' : bits < 64 ? 'Reasonable for a vault, where Argon2id slows guessing. Too short for a zip.'
    : bits < 90 ? 'Strong. Good for vaults, encrypted files and zips.' : 'Very strong, beyond any realistic guessing.';
  const normHex = s => String(s || '').toLowerCase().replace(/^sha-?256[:=\s]*/i, '').replace(/[^0-9a-f]/g, '');

  // ---- splitting a secret into pieces (Shamir's scheme over the 256-element field, one polynomial per byte) ----
  // Any k pieces rebuild the secret exactly; fewer than k carry no information about it at all.
  const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
  (() => { let x = 1; for (let i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x ^= (x << 1) ^ (x & 0x80 ? 0x11b : 0); x &= 0xff; } for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]; })();
  const mul = (a, b) => a && b ? EXP[LOG[a] + LOG[b]] : 0;
  const div = (a, b) => { if (!b) throw new Error('division by zero'); return a ? EXP[LOG[a] + 255 - LOG[b]] : 0; };
  function splitBytes(secret, n, k) {
    const shares = Array.from({ length: n }, () => new Uint8Array(secret.length));
    const coef = new Uint8Array(k - 1);
    for (let i = 0; i < secret.length; i++) {
      C.getRandomValues(coef);
      for (let x = 1; x <= n; x++) { let y = 0; for (let j = k - 2; j >= 0; j--) y = mul(y, x) ^ coef[j]; shares[x - 1][i] = mul(y, x) ^ secret[i]; }
    }
    coef.fill(0);
    return shares;
  }
  function joinBytes(points) {      // points: [{ x, y: Uint8Array }]
    const len = points[0].y.length, out = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      let acc = 0;
      for (const p of points) { let num = 1, den = 1; for (const q of points) if (q !== p) { num = mul(num, q.x); den = mul(den, p.x ^ q.x); } acc ^= mul(p.y[i], div(num, den)); }
      out[i] = acc;
    }
    return out;
  }
  const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  function b32(bytes) { let bits = 0, val = 0, out = ''; for (const b of bytes) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } } if (bits) out += B32[(val << (5 - bits)) & 31]; return out; }
  function unb32(str, len) {
    const out = new Uint8Array(len); let bits = 0, val = 0, o = 0;
    for (const ch of str) { const v = B32.indexOf(ch); if (v < 0) throw new Error('bad character'); val = (val << 5) | v; bits += 5; if (bits >= 8) { if (o < len) out[o++] = (val >>> (bits - 8)) & 255; bits -= 8; } }
    if (o !== len) throw new Error('wrong length');
    return out;
  }
  const te = new TextEncoder(), td = new TextDecoder('utf-8', { fatal: true });
  const hex = u8 => [...u8].map(x => x.toString(16).padStart(2, '0')).join('').toUpperCase();
  const sha = async u8 => new Uint8Array(await subtle.digest('SHA-256', u8));
  // piece text: VNS1.<set>.<k>.<n>.<piece number>.<length>.<data>.<check>
  async function splitSecret(text, n, k) {
    const secret = te.encode(text);
    if (!secret.length) throw new Error('There is nothing to split yet.');
    if (secret.length > 4000) throw new Error('That is too long to split. Keep it under about 4,000 characters.');
    if (!(k >= 2 && n >= k && n <= 16)) throw new Error('Choose between 2 and 16 pieces, with at least 2 needed.');
    // padded to a multiple of 32 bytes (a 0x80 marker, then zeros) so a piece does not reveal how long the secret is
    const padded = new Uint8Array(Math.ceil((secret.length + 1) / 32) * 32); padded.set(secret); padded[secret.length] = 0x80;
    const body = new Uint8Array(padded.length + 4); body.set(padded); body.set((await sha(padded)).subarray(0, 4), padded.length); padded.fill(0);
    const set = hex(C.getRandomValues(new Uint8Array(3))), shares = splitBytes(body, n, k), out = [];
    for (let i = 0; i < n; i++) {
      const head = ['VNS2', set, k, n, i + 1, body.length, b32(shares[i]).match(/.{1,5}/g).join('-')].join('.');
      out.push(head + '.' + hex((await sha(te.encode(head.replace(/-/g, '')))).subarray(0, 2)));
    }
    body.fill(0);
    return out;
  }
  async function joinShares(blob) {
    const raw = String(blob || '').toUpperCase().replace(/[^0-9A-Z.]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
    const found = raw.split(/(?=VNS[12]\.)/).filter(s => /^VNS[12]\./.test(s));
    if (!found.length) throw new Error('No pieces found. Each piece starts with "VNS2." Paste them in whole.');
    const pieces = new Map(); let meta = null;
    for (const [idx, pc] of found.entries()) {
      const f = pc.split('.');
      if (f.length < 8) throw new Error('Piece ' + (idx + 1) + ' is incomplete. Paste the whole piece.');
      const [ver, set, k, n, x, len, data, chk] = f;
      if (hex((await sha(te.encode(f.slice(0, 7).join('.')))).subarray(0, 2)) !== chk.slice(0, 4)) throw new Error('Piece ' + (idx + 1) + ' has a typo in it. Check it against the original.');
      const m = { set, k: +k, n: +n, len: +len, ver };
      if (meta && (meta.ver !== m.ver || meta.set !== m.set || meta.k !== m.k || meta.len !== m.len)) throw new Error('These pieces come from different secrets. Use pieces from the same set (they share the code "' + meta.set + '").');
      meta = meta || m;
      let y; try { y = unb32(data, m.len); } catch (e) { throw new Error('Piece ' + (idx + 1) + ' is damaged.'); }
      if (!(+x >= 1 && +x <= 255)) throw new Error('Piece ' + (idx + 1) + ' is damaged.');
      pieces.set(+x, y);
    }
    if (pieces.size < meta.k) throw new Error('This secret needs ' + meta.k + ' different pieces and only ' + pieces.size + ' ' + (pieces.size === 1 ? 'was' : 'were') + ' given.');
    const body = joinBytes([...pieces.entries()].slice(0, meta.k).map(([x, y]) => ({ x, y })));
    const secret = body.subarray(0, body.length - 4), want = (await sha(secret)).subarray(0, 4);
    if (!want.every((b, i) => b === body[body.length - 4 + i])) throw new Error('The pieces did not fit together. One of them may belong to another secret.');
    let end = secret.length;
    if (meta.ver === 'VNS2') { end = secret.lastIndexOf(0x80); if (end < 0) throw new Error('The pieces did not fit together. One of them may belong to another secret.'); }
    try { return td.decode(secret.subarray(0, end)); } finally { body.fill(0); }
  }
  // ---- two-factor codes (TOTP, RFC 6238) ----
  // Accepts a setup key (base32, spaces and dashes ignored) or a whole otpauth:// link.
  function parseOtp(text) {
    let t = String(text || '').trim(), digits = 6, period = 30, alg = 'SHA-1', label = '';
    if (/^otpauth:\/\//i.test(t)) {
      let u; try { u = new URL(t); } catch (e) { throw new Error('That setup link is not valid.'); }
      if (u.host.toLowerCase() !== 'totp') throw new Error('Only time-based codes are supported, and this link is for a different kind.');
      const q = u.searchParams; t = q.get('secret') || '';
      if (q.get('digits')) digits = +q.get('digits'); if (q.get('period')) period = +q.get('period');
      const a = (q.get('algorithm') || 'SHA1').toUpperCase().replace('-', ''); alg = { SHA1: 'SHA-1', SHA256: 'SHA-256', SHA512: 'SHA-512' }[a];
      if (!alg) throw new Error('That setup link uses a method this app does not support.');
      try { label = decodeURIComponent(u.pathname.replace(/^\/+/, '')); } catch (e) {}
      if (q.get('issuer') && !label.toLowerCase().startsWith(q.get('issuer').toLowerCase())) label = q.get('issuer') + (label ? ': ' + label : '');
    }
    const clean = t.replace(/[\s-]/g, '').replace(/=+$/, '').toUpperCase();
    if (!clean) throw new Error('Enter the setup key.');
    if (!/^[A-Z2-7]+$/.test(clean)) throw new Error('That setup key is not valid. It should contain only letters and the digits 2 to 7.');
    const out = []; let bits = 0, acc = 0;
    for (const ch of clean) { acc = (acc << 5) | 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(ch); bits += 5; if (bits >= 8) { bits -= 8; out.push((acc >> bits) & 0xff); } }
    if (!out.length) throw new Error('That setup key is too short.');
    if (![6, 7, 8].includes(digits) || !(period >= 5 && period <= 300)) throw new Error('That setup link asks for settings this app does not support.');
    return { secret: new Uint8Array(out), digits, period, alg, label: label.slice(0, 80) };
  }
  // Resolves to { code, left } - the current code and how many seconds it has left.
  async function totp(text, now) {
    const o = typeof text === 'string' ? parseOtp(text) : text, t = now == null ? Date.now() : now, step = Math.floor(t / 1000 / o.period);
    const msg = new Uint8Array(8); new DataView(msg.buffer).setBigUint64(0, BigInt(step));
    const key = await crypto.subtle.importKey('raw', o.secret, { name: 'HMAC', hash: o.alg }, false, ['sign']);
    const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, msg)), off = mac[mac.length - 1] & 15;
    const num = ((mac[off] & 0x7f) << 24 | mac[off + 1] << 16 | mac[off + 2] << 8 | mac[off + 3]) >>> 0;
    return { code: String(num % 10 ** o.digits).padStart(o.digits, '0'), left: o.period - Math.floor(t / 1000) % o.period };
  }

  return { parseOtp, totp, pick, passphrase, verdict, normHex, splitSecret, joinShares, _gf: { mul, div, splitBytes, joinBytes } };
})();
if (typeof module !== 'undefined') module.exports = Tools;
