// Public keys: encrypting for a person without sharing a passphrase, and signing.
//
// A person's key is two P-256 key pairs: one for encryption (ECDH) and one for signing (ECDSA).
// Public card:  VNK1.<name>.<both public keys, 130 bytes>.<check>      (base64url parts)
// Encrypting for a key: a fresh one-time key pair is made; ECDH with the recipient's public key, then
//   HKDF-SHA-256 (random salt, info bound to both public keys) gives a 256-bit key. A 113-byte header
//   "VNPK1\0\0\0" | recipient id (8) | one-time public key (65) | salt (32) is followed by an ordinary
//   Vault Notes encrypted archive whose "passphrase" is that key.
// Signature:  VNSIG1.<signer's public keys>.<ECDSA P-256/SHA-256 signature, 64 bytes>.<time>
//   over "VaultNotes sig v1\n<kind>\n<time>\n<SHA-256 of the content, hex>".
const PK = (() => {
  const subtle = globalThis.crypto.subtle, te = new TextEncoder(), td = new TextDecoder();
  const MAGIC = 'VNPK1\0\0\0', HEAD = 113;
  const b64u = u8 => { let s = ''; for (const b of u8) s += String.fromCharCode(b); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
  const unb64u = s => { const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/')); const u = new Uint8Array(bin.length); for (let i = 0; i < u.length; i++) u[i] = bin.charCodeAt(i); return u; };
  const cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let p = 0; for (const x of a) { o.set(x, p); p += x.length; } return o; };
  const hex = u8 => [...u8].map(b => b.toString(16).padStart(2, '0')).join('');
  const sha = async u8 => new Uint8Array(await subtle.digest('SHA-256', u8));
  const shaHex = async u8 => hex(await sha(u8));
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

  async function create(name) {
    const e = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const s = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    const raw = async k => new Uint8Array(await subtle.exportKey('raw', k));
    return { name: String(name || '').trim().slice(0, 60), made: Date.now(), keys: b64u(cat(await raw(e.publicKey), await raw(s.publicKey))),
      ecdh: await subtle.exportKey('jwk', e.privateKey), ecdsa: await subtle.exportKey('jwk', s.privateKey) };
  }
  const keysOf = me => unb64u(me.keys);
  async function card(nameOrMe, keys) {
    const name = typeof nameOrMe === 'string' ? nameOrMe : nameOrMe.name, k = keys || keysOf(nameOrMe);
    const body = 'VNK1.' + b64u(te.encode(name)) + '.' + b64u(k);
    return body + '.' + hex((await sha(te.encode(body))).subarray(0, 2));
  }
  async function readCard(text) {
    const m = String(text || '').replace(/\s+/g, '').match(/VNK1\.([A-Za-z0-9_-]*)\.([A-Za-z0-9_-]+)\.([0-9a-fA-F]{4})/);
    if (!m) throw new Error('That is not a Vault Notes public key. It should start with VNK1.');
    const body = 'VNK1.' + m[1] + '.' + m[2];
    if (hex((await sha(te.encode(body))).subarray(0, 2)) !== m[3].toLowerCase()) throw new Error('This key has a typo or is incomplete. Copy it again.');
    let keys, name; try { keys = unb64u(m[2]); name = td.decode(unb64u(m[1])); } catch (e) { throw new Error('This key has a typo or is incomplete. Copy it again.'); }
    if (keys.length !== 130 || keys[0] !== 4 || keys[65] !== 4) throw new Error('This key has a typo or is incomplete. Copy it again.');
    try { await subtle.importKey('raw', keys.subarray(0, 65), { name: 'ECDH', namedCurve: 'P-256' }, false, []); await subtle.importKey('raw', keys.subarray(65), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']); }
    catch (e) { throw new Error('This key is not valid.'); }
    return { name: name.replace(/[\x00-\x1f]/g, '').slice(0, 60), keys, card: body + '.' + m[3].toLowerCase() };
  }
  // a short code two people can read to each other to be sure a key was not swapped on the way
  async function fingerprint(keys) { return hex((await sha(keys)).subarray(0, 10)).toUpperCase().match(/.{4}/g).join(' '); }

  async function derive(priv, pubRaw, salt, eph, rcpt) {
    const pub = await subtle.importKey('raw', pubRaw, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const bits = await subtle.deriveBits({ name: 'ECDH', public: pub }, priv, 256);
    const base = await subtle.importKey('raw', bits, 'HKDF', false, ['deriveBits']);
    const key = new Uint8Array(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info: cat(te.encode('VaultNotes pk v1'), eph, rcpt) }, base, 256));
    return b64u(key);
  }
  // returns the header to write first and the key to hand to the archive writer
  async function sealKey(recipientKeys) {
    const rcpt = recipientKeys.subarray(0, 65), salt = globalThis.crypto.getRandomValues(new Uint8Array(32));
    const e = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
    const eph = new Uint8Array(await subtle.exportKey('raw', e.publicKey));
    const pass = await derive(e.privateKey, rcpt, salt, eph, rcpt);
    return { head: cat(te.encode(MAGIC), (await sha(recipientKeys)).subarray(0, 8), eph, salt), pass };
  }
  const isSealed = head => head.length >= 8 && td.decode(head.subarray(0, 8)) === MAGIC;
  async function openKey(head, me) {
    if (head.length < HEAD || !isSealed(head)) throw new Error('This was not encrypted for a key.');
    const mine = keysOf(me);
    if (!same(head.subarray(8, 16), (await sha(mine)).subarray(0, 8))) throw new Error('This was encrypted for a different key, not the one in this vault.');
    const priv = await subtle.importKey('jwk', me.ecdh, { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
    try { return await derive(priv, head.subarray(16, 81), head.subarray(81, 113), head.subarray(16, 81), mine.subarray(0, 65)); }
    catch (e) { throw new Error('This file is damaged.'); }
  }

  const sigMsg = (kind, when, digestHex) => te.encode('VaultNotes sig v1\n' + kind + '\n' + when + '\n' + digestHex);
  async function sign(me, digestHex, kind) {
    const priv = await subtle.importKey('jwk', me.ecdsa, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']), when = Date.now().toString(36);
    const sig = new Uint8Array(await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, priv, sigMsg(kind, when, digestHex)));
    return 'VNSIG1.' + b64u(keysOf(me)) + '.' + b64u(sig) + '.' + when;
  }
  // Resolves to { ok, keys, when } - ok is false when the content or the signature was changed.
  async function verify(sigText, digestHex, kind) {
    const m = String(sigText || '').replace(/\s+/g, '').match(/VNSIG1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([0-9a-z]{1,12})/);
    if (!m) throw new Error('No signature was found. It should start with VNSIG1.');
    let keys, sig; try { keys = unb64u(m[1]); sig = unb64u(m[2]); } catch (e) { throw new Error('The signature is incomplete.'); }
    if (keys.length !== 130 || sig.length !== 64) throw new Error('The signature is incomplete.');
    let pub; try { pub = await subtle.importKey('raw', keys.subarray(65), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']); } catch (e) { throw new Error('The signature is incomplete.'); }
    const ok = await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pub, sig, sigMsg(kind, m[3], digestHex));
    return { ok, keys, when: parseInt(m[3], 36) };
  }
  // signed text travels through email and chat, which change line endings and trailing spaces
  const normText = t => String(t || '').replace(/\r\n?/g, '\n').split('\n').map(l => l.replace(/[ \t]+$/, '')).join('\n').replace(/^\n+|\n+$/g, '');
  const SIGNED = ['-----VAULT NOTES SIGNED TEXT-----', '-----SIGNATURE-----', '-----END VAULT NOTES SIGNED TEXT-----'];
  async function signText(me, text) {
    const t = normText(text); if (!t) throw new Error('There is no text to sign.');
    if (t.split('\n').some(l => SIGNED.includes(l))) throw new Error('That text already contains a signed block. Sign the plain text.');
    return SIGNED[0] + '\n' + t + '\n' + SIGNED[1] + '\n' + await sign(me, await shaHex(te.encode(t)), 'text') + '\n' + SIGNED[2];
  }
  async function verifyText(block) {
    const s = String(block || '').replace(/\r\n?/g, '\n'), a = s.indexOf(SIGNED[0]), b = s.lastIndexOf(SIGNED[1]), c = s.lastIndexOf(SIGNED[2]);
    if (a < 0 || b < a || c < b) throw new Error('Paste the whole signed block, including its first and last lines.');
    const text = normText(s.slice(a + SIGNED[0].length, b));
    return { text, ...(await verify(s.slice(b + SIGNED[1].length, c), await shaHex(te.encode(text)), 'text')) };
  }
  const isSignedText = s => String(s || '').includes(SIGNED[0]);
  return { create, card, readCard, fingerprint, keysOf, sealKey, openKey, isSealed, sign, verify, signText, verifyText, isSignedText, normText, shaHex, b64u, unb64u, HEAD, MAGIC };
})();
if (typeof module !== 'undefined') module.exports = PK;
