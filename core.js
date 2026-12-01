// Vault Notes crypto core, format v1. Uses only the browser's built-in Web Crypto.
// Layout: passphrase + Secret Key -> KEK -> wraps random master key (MK)
//         MK -> wrap key -> wraps a fresh random key per item -> encrypts the item.
const VN = (() => {
  const enc = new TextEncoder(), dec = new TextDecoder();
  const C = globalThis.crypto, subtle = C.subtle;
  const rand = n => C.getRandomValues(new Uint8Array(n));
  const KDF_ITER = 1000000;
  const FORMAT = 'vaultnotes-package';

  function concat(...arrs) {
    const out = new Uint8Array(arrs.reduce((n, a) => n + a.length, 0));
    let o = 0; for (const a of arrs) { out.set(a, o); o += a.length; }
    return out;
  }
  function b64(u8) {
    let s = ''; const CH = 0x8000;
    for (let i = 0; i < u8.length; i += CH) s += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
    return btoa(s);
  }
  function unb64(s) {
    const b = atob(s), u = new Uint8Array(b.length);
    for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i);
    return u;
  }
  function uuid() {
    const r = rand(16); r[6] = (r[6] & 0x0f) | 0x40; r[8] = (r[8] & 0x3f) | 0x80;
    const h = [...r].map(x => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }

  // ---- Secret Key: 128 random bits, shown as Crockford base32 ----
  const B32 = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  function skEncode(bytes) {
    let bits = 0n; for (const b of bytes) bits = (bits << 8n) | BigInt(b);
    bits <<= 2n; // 128 -> 130 bits = 26 chars
    let s = ''; for (let i = 25; i >= 0; i--) s += B32[Number((bits >> BigInt(i * 5)) & 31n)];
    return 'V1-' + s.match(/.{1,5}/g).join('-');
  }
  function skDecode(str) {
    let s = String(str || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
    if (s.length === 28 && s.startsWith('V1')) s = s.slice(2);
    s = s.replace(/O/g, '0').replace(/[IL]/g, '1');
    if (s.length !== 26) throw new Error('The Secret Key should be 26 characters after "V1".');
    let bits = 0n;
    for (const ch of s) {
      const v = B32.indexOf(ch);
      if (v < 0) throw new Error('The Secret Key contains a character that is never used: ' + ch);
      bits = (bits << 5n) | BigInt(v);
    }
    if (bits & 3n) throw new Error('The Secret Key has a typo in it.');
    bits >>= 2n;
    const out = new Uint8Array(16);
    for (let i = 15; i >= 0; i--) { out[i] = Number(bits & 255n); bits >>= 8n; }
    return out;
  }

  // ---- key derivation ----
  async function deriveKEK(pass, skBytes, header, vaultId) {
    if (header.v !== 1 || header.kdf.alg !== 'PBKDF2-SHA512+HKDF') throw new Error('This vault uses a newer format than this app understands.');
    const pk = await subtle.importKey('raw', enc.encode(pass.normalize('NFKC')), 'PBKDF2', false, ['deriveBits']);
    const stretched = new Uint8Array(await subtle.deriveBits(
      { name: 'PBKDF2', hash: 'SHA-512', salt: header.kdf.salt, iterations: header.kdf.iter }, pk, 256));
    const ikm = concat(stretched, skBytes);
    const hk = await subtle.importKey('raw', ikm, 'HKDF', false, ['deriveKey']);
    stretched.fill(0); ikm.fill(0);
    return subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-512', salt: header.kdf.salt, info: enc.encode('vaultnotes/v1/kek/' + vaultId) },
      hk, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  async function gcmEnc(key, data, aad) {
    const iv = rand(12);
    const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(aad) }, key, data));
    return { iv, ct };
  }
  async function gcmDec(key, box, aad) {
    return new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: box.iv, additionalData: enc.encode(aad) }, key, box.ct));
  }
  async function sessionFromMK(vaultId, mk) {
    const hk = await subtle.importKey('raw', mk, 'HKDF', false, ['deriveKey']);
    const wrapKey = await subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-512', salt: new Uint8Array(32), info: enc.encode('vaultnotes/v1/wrap/' + vaultId) },
      hk, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    return { vaultId, mk, wrapKey };
  }
  async function makeHeader(vaultId, pass, skBytes, mk, iter) {
    const header = { v: 1, kdf: { alg: 'PBKDF2-SHA512+HKDF', iter: iter || KDF_ITER, salt: rand(16) } };
    const kek = await deriveKEK(pass, skBytes, header, vaultId);
    header.mk = await gcmEnc(kek, mk, 'mk|' + vaultId);
    return header;
  }

  // ---- vault lifecycle ----
  async function createVault(name, pass, opts = {}) {
    const id = uuid(), skBytes = rand(16), mk = rand(32);
    const header = await makeHeader(id, pass, skBytes, mk, opts.iter);
    const vault = { id, name, created: Date.now(), header, sk: skEncode(skBytes), settings: { autoLock: 5 } };
    return { vault, session: await sessionFromMK(id, mk) };
  }
  async function openVault(vault, pass, skString) {
    const skBytes = skDecode(skString);
    const kek = await deriveKEK(pass, skBytes, vault.header, vault.id);
    let mk;
    try { mk = await gcmDec(kek, vault.header.mk, 'mk|' + vault.id); }
    catch (e) { throw new Error('That passphrase and Secret Key do not open this vault.'); }
    return sessionFromMK(vault.id, mk);
  }
  async function changePassphrase(vault, session, newPass) {
    return makeHeader(vault.id, newPass, skDecode(vault.sk), session.mk, vault.header.kdf.iter);
  }
  async function changeSecretKey(vault, session, pass) {
    const skBytes = rand(16);
    const header = await makeHeader(vault.id, pass, skBytes, session.mk, vault.header.kdf.iter);
    return { header, sk: skEncode(skBytes) };
  }
  function closeSession(session) { if (session && session.mk) session.mk.fill(0); }

  // ---- items ----
  const aadFor = (s, id, type) => s.vaultId + '|' + id + '|' + type;
  async function sealItem(session, id, type, bytes) {
    const raw = rand(32);
    const key = await subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);
    const aad = aadFor(session, id, type);
    const wk = await gcmEnc(session.wrapKey, raw, 'key|' + aad);
    raw.fill(0);
    const body = await gcmEnc(key, bytes, aad);
    return { wk, iv: body.iv, ct: body.ct };
  }
  async function openItem(session, rec) {
    const aad = aadFor(session, rec.id, rec.type);
    const raw = await gcmDec(session.wrapKey, rec.wk, 'key|' + aad);
    const key = await subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
    raw.fill(0);
    return gcmDec(key, { iv: rec.iv, ct: rec.ct }, aad);
  }
  const sealJSON = (s, id, type, obj) => sealItem(s, id, type, enc.encode(JSON.stringify(obj)));
  const openJSON = async (s, rec) => JSON.parse(dec.decode(await openItem(s, rec)));

  // ---- PIN quick re-lock (memory only; never written to storage) ----
  async function pinKey(pin, salt) {
    const pk = await subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveKey']);
    return subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 300000 }, pk,
      { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  async function pinWrap(session, pin) {
    const salt = rand(16);
    return { salt, box: await gcmEnc(await pinKey(pin, salt), session.mk, 'pin|' + session.vaultId), vaultId: session.vaultId };
  }
  async function pinUnwrap(wrap, pin) {
    const mk = await gcmDec(await pinKey(pin, wrap.salt), wrap.box, 'pin|' + wrap.vaultId);
    return sessionFromMK(wrap.vaultId, mk);
  }

  // ---- biometric unlock: a passkey's PRF output (released by the device's secure hardware) wraps a key ----
  async function bioKey(vaultId, mode, prfOut, extra) {
    const ikm = extra ? concat(prfOut, extra) : prfOut;
    const hk = await subtle.importKey('raw', ikm, 'HKDF', false, ['deriveKey']);
    return subtle.deriveKey({ name: 'HKDF', hash: 'SHA-512', salt: new Uint8Array(32), info: enc.encode('vaultnotes/v1/bio/' + mode + '/' + vaultId) },
      hk, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  async function pinStretch(pin, salt) {
    const pk = await subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveBits']);
    return new Uint8Array(await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 300000 }, pk, 256));
  }
  // modes 'bio' and 'bio+pin': the biometric key (plus PIN) opens the master key directly
  async function bioWrapMK(session, prfOut, pin) {
    const mode = pin ? 'bio+pin' : 'bio', pinSalt = pin ? rand(16) : null;
    const key = await bioKey(session.vaultId, mode, prfOut, pin ? await pinStretch(pin, pinSalt) : null);
    return { mode, pinSalt, box: await gcmEnc(key, session.mk, 'bio|' + mode + '|' + session.vaultId) };
  }
  async function bioUnwrapMK(vaultId, bio, prfOut, pin) {
    const key = await bioKey(vaultId, bio.mode, prfOut, bio.mode === 'bio+pin' ? await pinStretch(pin || '', bio.pinSalt) : null);
    let mk;
    try { mk = await gcmDec(key, bio.box, 'bio|' + bio.mode + '|' + vaultId); }
    catch (e) { throw new Error(bio.mode === 'bio+pin' ? 'Wrong PIN.' : 'The biometric key did not open this vault.'); }
    return sessionFromMK(vaultId, mk);
  }
  // mode 'bio+pass': the biometric key guards the Secret Key; the passphrase is still required
  async function bioWrapSK(vaultId, prfOut, sk) {
    return gcmEnc(await bioKey(vaultId, 'bio+pass', prfOut), enc.encode(sk), 'sk|' + vaultId);
  }
  async function bioUnwrapSK(vaultId, box, prfOut) {
    try { return dec.decode(await gcmDec(await bioKey(vaultId, 'bio+pass', prfOut), box, 'sk|' + vaultId)); }
    catch (e) { throw new Error('The biometric key did not release the Secret Key.'); }
  }

  // ---- migration package: ciphertext only, never the Secret Key ----
  const boxOut = b => ({ iv: b64(b.iv), ct: b64(b.ct) });
  const boxIn = b => ({ iv: unb64(b.iv), ct: unb64(b.ct) });
  function packVault(vault, items) {
    const h = vault.header;
    return {
      id: vault.id, name: vault.name, created: vault.created, hint: vault.hint || '',
      header: { v: h.v, kdf: { alg: h.kdf.alg, iter: h.kdf.iter, salt: b64(h.kdf.salt) }, mk: boxOut(h.mk) },
      items: items.map(r => ({ id: r.id, type: r.type, ref: r.ref || '', wk: boxOut(r.wk), iv: b64(r.iv), ct: b64(r.ct) })),
    };
  }
  function makePackage(packed) {
    return JSON.stringify({ format: FORMAT, v: 1, exported: new Date().toISOString(), vaults: packed });
  }
  function readPackage(text) {
    let p;
    try { p = JSON.parse(text); } catch (e) { throw new Error('That file is not a Vault Notes package.'); }
    if (!p || p.format !== FORMAT) throw new Error('That file is not a Vault Notes package.');
    if (p.v !== 1) throw new Error('That package was made by a newer version of the app.');
    return p.vaults.map(v => ({
      vault: {
        id: v.id, name: v.name, created: v.created, hint: typeof v.hint === 'string' ? v.hint.slice(0, 120) : '',
        header: { v: v.header.v, kdf: { alg: v.header.kdf.alg, iter: v.header.kdf.iter, salt: unb64(v.header.kdf.salt) }, mk: boxIn(v.header.mk) },
      },
      items: v.items.map(r => ({ id: r.id, vaultId: v.id, type: r.type, ref: r.ref || '', wk: boxIn(r.wk), iv: unb64(r.iv), ct: unb64(r.ct) })),
    }));
  }

  return { KDF_ITER, uuid, rand, b64, unb64, skEncode, skDecode, createVault, openVault, changePassphrase, changeSecretKey, closeSession,
    sealItem, openItem, sealJSON, openJSON, pinWrap, pinUnwrap, bioWrapMK, bioUnwrapMK, bioWrapSK, bioUnwrapSK, packVault, makePackage, readPackage };
})();
if (typeof module !== 'undefined') module.exports = VN;
