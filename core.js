// Vault Notes crypto core, format v1. Uses only the browser's built-in Web Crypto.
// Layout: passphrase + Secret Key -> KEK -> wraps random master key (MK)
//         MK -> wrap key -> wraps a fresh random key per item -> encrypts the item.
const VN = (() => {
  const enc = new TextEncoder(), dec = new TextDecoder();
  const C = globalThis.crypto, subtle = C.subtle;
  const rand = n => C.getRandomValues(new Uint8Array(n));
  const KDF_ITER = 1000000;
  const PBKDF = 'PBKDF2-SHA512+HKDF', ARGON = 'Argon2id+HKDF';
  const ARGON_PARAMS = { alg: ARGON, m: 65536, t: 3, p: 1 };      // 64 MiB of memory, 3 passes
  let argon2 = null;                                             // supplied by the page: ({password, salt, m, t, p}) -> 32 bytes
  const setArgon2 = fn => { argon2 = fn; };
  const defaultKdf = () => argon2 ? { ...ARGON_PARAMS } : { alg: PBKDF, iter: KDF_ITER };
  const kdfParams = k => { const { salt, ...rest } = k; return rest; };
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
  // turns a passphrase into 32 bytes, slowly, by the method named in k
  async function stretch(pass, k) {
    const pw = enc.encode(pass.normalize('NFKC'));
    if (k.alg === PBKDF) {
      const pk = await subtle.importKey('raw', pw, 'PBKDF2', false, ['deriveBits']);
      return new Uint8Array(await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-512', salt: k.salt, iterations: k.iter }, pk, 256));
    }
    if (k.alg === ARGON) {
      if (!argon2) throw new Error('This is protected with Argon2id, which this page is not able to run.');
      const out = new Uint8Array(await argon2({ password: pw, salt: k.salt, m: k.m, t: k.t, p: k.p }));
      if (out.length !== 32) throw new Error('Argon2id returned an unexpected result.');
      return out;
    }
    throw new Error('This uses a newer format than this app understands.');
  }
  async function deriveKEK(pass, skBytes, header, vaultId) {
    if (header.v !== 1) throw new Error('This vault uses a newer format than this app understands.');
    const k = header.kdf || {};
    if ((k.m && !(k.m <= 262144 && k.t <= 10 && k.p <= 4)) || (k.iter && !(k.iter <= 10000000))) throw new Error('This vault asks for settings outside what the app accepts.');
    const stretched = await stretch(pass, header.kdf);
    const ikm = concat(stretched, skBytes);
    const hk = await subtle.importKey('raw', ikm, 'HKDF', false, ['deriveKey']);
    stretched.fill(0); ikm.fill(0);
    return subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-512', salt: header.kdf.salt, info: enc.encode('vaultnotes/v1/kek/' + vaultId) },
      hk, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  const boxOut = b => ({ iv: b64(b.iv), ct: b64(b.ct) });
  const boxIn = b => ({ iv: unb64(b.iv), ct: unb64(b.ct) });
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
    const macKey = await subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-512', salt: new Uint8Array(32), info: enc.encode('vaultnotes/v1/sync/' + vaultId) },
      hk, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign', 'verify']);
    return { vaultId, mk, wrapKey, macKey };
  }
  async function makeHeader(vaultId, pass, skBytes, mk, kdf) {
    const header = { v: 1, kdf: { ...(kdf || defaultKdf()), salt: rand(16) } };
    const kek = await deriveKEK(pass, skBytes, header, vaultId);
    header.mk = await gcmEnc(kek, mk, 'mk|' + vaultId);
    return header;
  }

  // ---- vault lifecycle ----
  // A Secret Key can also be words the user chose. Those are far easier to guess than 128 random bits, so they are first put through
  // Argon2id with a salt tied to the vault; the result stands in for the 128 random bits. That is internal: what is stored, shown and typed is the user's own text.
  // Text is read as a generated key when it starts with V1, or is 26 unbroken characters that decode as one.
  async function skResolve(text, vaultId) {
    const s = String(text || '').trim(), looks = /^v1[-\s]/i.test(s) || /^v1[0-9a-z]{26}$/i.test(s);
    const std = () => { const bytes = skDecode(s); return { bytes, custom: false, text: skEncode(bytes) }; };
    if (looks) return std();
    if (/^[0-9a-z]{5}([-\s][0-9a-z]{5}){4}[-\s][0-9a-z]$/i.test(s) || (/^[0-9a-z]{26}$/i.test(s) && /\d/.test(s))) { try { return std(); } catch (e) {} }
    if (!s) throw new Error('Enter the Secret Key.');
    const salt = new Uint8Array(await subtle.digest('SHA-256', enc.encode('vaultnotes/v1/chosen-sk/' + vaultId))).slice(0, 16);
    return { bytes: (await stretch(s, { ...ARGON_PARAMS, salt })).slice(0, 16), custom: true, text: s };
  }
  async function chosenSK(text, vaultId) {
    const r = await skResolve(text, vaultId);
    if (!r.custom && !/^v1/i.test(String(text).trim())) throw new Error('That has the same shape as a generated key. Add or remove a character.');
    return r;
  }
  async function createVault(name, pass, opts = {}) {
    const id = uuid(), mk = rand(32), own = opts.skText ? await chosenSK(opts.skText, id) : null, skBytes = own ? own.bytes : rand(16);
    const header = await makeHeader(id, pass, skBytes, mk, opts.kdf || (opts.iter ? { alg: PBKDF, iter: opts.iter } : null));
    const vault = { id, name, created: Date.now(), header, sk: own ? own.text : skEncode(skBytes), settings: { autoLock: 5 } };
    return { vault, session: await sessionFromMK(id, mk) };
  }
  async function openVault(vault, pass, skString) {
    const skBytes = (await skResolve(skString, vault.id)).bytes;
    const kek = await deriveKEK(pass, skBytes, vault.header, vault.id);
    let mk;
    try { mk = await gcmDec(kek, vault.header.mk, 'mk|' + vault.id); }
    catch (e) { throw new Error('That passphrase and Secret Key do not open this vault.'); }
    return sessionFromMK(vault.id, mk);
  }
  async function changePassphrase(vault, session, newPass) {
    return makeHeader(vault.id, newPass, (await skResolve(vault.sk, vault.id)).bytes, session.mk, kdfParams(vault.header.kdf));
  }
  async function changeSecretKey(vault, session, pass, skText) {
    const own = skText ? await chosenSK(skText, vault.id) : null, skBytes = own ? own.bytes : rand(16);
    const header = await makeHeader(vault.id, pass, skBytes, session.mk, kdfParams(vault.header.kdf));
    return { header, sk: own ? own.text : skEncode(skBytes) };
  }
  // re-lock the same master key under Argon2id (the passphrase and Secret Key stay the same)
  async function upgradeKdf(vault, session, pass) {
    if (!argon2) throw new Error('Argon2id is not able to run on this page.');
    return makeHeader(vault.id, pass, (await skResolve(vault.sk, vault.id)).bytes, session.mk, { ...ARGON_PARAMS });
  }
  function closeSession(session) { if (session && session.mk) session.mk.fill(0); }

  // ---- recovery code: a second, separate lock on the master key, for when the passphrase or Secret Key is lost ----
  // 28 random characters (140 bits) and two that catch typing slips. It is random, so it needs no slow stretching.
  // It lives beside the vault header with its own signed stamp, so it can be added, replaced or removed without touching anything else.
  const recCheck = async body => { const h = new Uint8Array(await subtle.digest('SHA-256', enc.encode('vaultnotes/v1/recovery-check/' + body))); return B32[h[0] & 31] + B32[h[1] & 31]; };
  async function recMake() {
    const body = [...rand(28)].map(b => B32[b & 31]).join(''), all = body + await recCheck(body);
    return 'R1-' + all.match(/.{5}/g).join('-');
  }
  // accepts the code alone, or a whole recovery sheet or rejoined text with the code somewhere in it
  async function recRead(text) {
    const s = String(text || '').toUpperCase(), m = /R1(?:[-\s]*[0-9A-Z]){30}(?![0-9A-Z])/.exec(s), raw = m ? m[0].slice(2) : s;
    const c = raw.replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
    if (c.length !== 30) throw new Error('A recovery code starts with R1 and then has 30 letters and numbers.');
    if (await recCheck(c.slice(0, 28)) !== c.slice(28)) throw new Error('That recovery code has a typing mistake in it somewhere.');
    return c.slice(0, 28);
  }
  async function recKey(code, vaultId, salt) {
    const hk = await subtle.importKey('raw', enc.encode(await recRead(code)), 'HKDF', false, ['deriveKey']);
    return subtle.deriveKey({ name: 'HKDF', hash: 'SHA-512', salt, info: enc.encode('vaultnotes/v1/recovery/' + vaultId) }, hk, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  const recMsg = (id, r) => enc.encode(['rec', id, r.mt, r.dv, r.box ? b64(r.salt) + '|' + b64(r.box.iv) + '|' + b64(r.box.ct) : 'off'].join('|'));
  // code null records that it was turned off, so other devices drop it too
  async function recSet(session, code, mt, dv) {
    const r = { mt, dv, box: null, salt: null };
    if (code) { r.salt = rand(32); r.box = await gcmEnc(await recKey(code, session.vaultId, r.salt), session.mk, 'rec|' + session.vaultId); }
    return recSign(session, r, mt, dv);
  }
  async function recSign(session, r, mt, dv) { const o = { ...r, mt, dv }; o.sig = new Uint8Array(await subtle.sign('HMAC', session.macKey, recMsg(session.vaultId, o))); return o; }
  async function recVerify(session, r) { try { return !!(r && r.sig) && r.mt > 0 && await subtle.verify('HMAC', session.macKey, r.sig, recMsg(session.vaultId, r)); } catch (e) { return false; } }
  async function recOpen(vault, code) {
    if (!vault.rec || !vault.rec.box) throw new Error('This vault has no recovery code.');
    const key = await recKey(code, vault.id, vault.rec.salt); let mk;
    try { mk = await gcmDec(key, vault.rec.box, 'rec|' + vault.id); } catch (e) { throw new Error('That is not the recovery code for this vault. It may have been replaced since.'); }
    return sessionFromMK(vault.id, mk);
  }
  const recOut = r => ({ mt: r.mt, dv: r.dv, sig: b64(r.sig), ...(r.box ? { salt: b64(r.salt), box: boxOut(r.box) } : {}) });
  const recIn = o => { try { return o && o.mt > 0 ? { mt: o.mt, dv: String(o.dv), sig: unb64(o.sig), salt: o.box ? unb64(o.salt) : null, box: o.box ? boxIn(o.box) : null } : null; } catch (e) { return null; } };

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

  // ---- sync metadata: every item carries a change stamp (mt, dv) signed with a key only vault holders have,
  //      so a storage service cannot forge deletions or roll a note back to older contents ----
  async function itemMsg(rec) {
    let digest = 'tomb:' + (rec.was || '');
    if (rec.type !== 'tomb') digest = b64(new Uint8Array(await subtle.digest('SHA-256', concat(rec.wk.iv, rec.wk.ct, rec.iv, rec.ct))));
    return enc.encode([rec.id, rec.type, rec.ref || '', rec.mt, rec.dv, digest].join('|'));
  }
  async function signItem(session, rec) { return new Uint8Array(await subtle.sign('HMAC', session.macKey, await itemMsg(rec))); }
  async function verifyItem(session, rec) {
    try { return !!rec.sig && rec.mt > 0 && await subtle.verify('HMAC', session.macKey, rec.sig, await itemMsg(rec)); } catch (e) { return false; }
  }
  const headerOut = h => ({ v: h.v, kdf: { ...kdfParams(h.kdf), salt: b64(h.kdf.salt) }, mk: boxOut(h.mk) });
  const headerIn = h => ({ v: h.v, kdf: { ...h.kdf, salt: unb64(h.kdf.salt) }, mk: boxIn(h.mk) });
  const metaMsg = (v, m) => enc.encode(['meta', v.id, v.name, v.hint || '', m.mt, m.dv, JSON.stringify(headerOut(v.header))].join('|'));
  async function signMeta(session, vault, mt, dv) {
    const m = { mt, dv }; m.sig = new Uint8Array(await subtle.sign('HMAC', session.macKey, metaMsg(vault, m))); return m;
  }
  async function verifyMeta(session, vault) {
    try { return !!(vault.meta && vault.meta.sig) && await subtle.verify('HMAC', session.macKey, vault.meta.sig, metaMsg(vault, vault.meta)); } catch (e) { return false; }
  }
  const metaOut = v => ({ name: v.name, hint: v.hint || '', created: v.created, header: headerOut(v.header), mt: v.meta.mt, dv: v.meta.dv, sig: b64(v.meta.sig), ...(v.rec ? { rec: recOut(v.rec) } : {}) });
  const metaIn = (id, o) => ({ id, name: String(o.name || '').slice(0, 60), hint: String(o.hint || '').slice(0, 120), created: o.created, header: headerIn(o.header), meta: { mt: o.mt, dv: o.dv, sig: unb64(o.sig) }, ...(recIn(o.rec) ? { rec: recIn(o.rec) } : {}) });
  // a stable id for the copy kept when two devices changed the same note, so every device files it under the same id
  async function conflictId(noteId, mt, dv) {
    const hx = [...new Uint8Array(await subtle.digest('SHA-256', enc.encode('conflict|' + noteId + '|' + mt + '|' + dv)))].map(x => x.toString(16).padStart(2, '0')).join('');
    return 'c' + hx.slice(0, 31);
  }
  // key material tied to this vault and a label: the same on every device that has the vault, and worked out from nothing but the master key
  async function vaultBytes(session, label, len) {
    const hk = await subtle.importKey('raw', session.mk, 'HKDF', false, ['deriveBits']);
    return new Uint8Array(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-512', salt: new Uint8Array(32), info: enc.encode('vaultnotes/v1/' + label + '/' + session.vaultId) }, hk, len * 8));
  }
  // small secrets kept only on this device (for example a sync service token), encrypted under the vault key
  const sealLocal = (session, label, text) => gcmEnc(session.wrapKey, enc.encode(text), 'local|' + label + '|' + session.vaultId);
  const openLocal = async (session, label, box) => dec.decode(await gcmDec(session.wrapKey, box, 'local|' + label + '|' + session.vaultId));

  // items as JSON (binary as base64). noCt leaves the ciphertext out, for files stored separately.
  function itemOut(r, noCt) {
    const o = { id: r.id, type: r.type, ref: r.ref || '' };
    if (r.mt !== undefined) { o.mt = r.mt; o.dv = r.dv; if (r.sig) o.sig = b64(r.sig); }
    if (r.type === 'tomb') { o.was = r.was || ''; return o; }
    o.wk = boxOut(r.wk); o.iv = b64(r.iv);
    if (noCt) o.n = r.ct ? r.ct.length : r.n; else o.ct = b64(r.ct);
    return o;
  }
  function itemIn(o, vaultId) {
    const r = { id: String(o.id), vaultId, type: o.type, ref: o.ref || '' };
    if (o.mt !== undefined) { r.mt = o.mt; r.dv = String(o.dv); if (o.sig) r.sig = unb64(o.sig); }
    if (o.type === 'tomb') { r.was = o.was || ''; return r; }
    if (!['note', 'ver', 'blob'].includes(o.type)) throw new Error('Unknown item type in the data.');
    r.wk = boxIn(o.wk); r.iv = unb64(o.iv);
    if (o.ct !== undefined) r.ct = unb64(o.ct); else r.n = o.n;
    return r;
  }

  // ---- migration package: ciphertext only, never the Secret Key ----
  function packVault(vault, items) {
    const p = { id: vault.id, name: vault.name, created: vault.created, hint: vault.hint || '', header: headerOut(vault.header), items: items.map(r => itemOut(r)) };
    if (vault.meta && vault.meta.sig) p.meta = { mt: vault.meta.mt, dv: vault.meta.dv, sig: b64(vault.meta.sig) };
    if (vault.rec) p.rec = recOut(vault.rec);
    if (vault.dropboxKey) p.dropboxKey = vault.dropboxKey;
    return p;
  }
  function makePackage(packed) {
    return JSON.stringify({ format: FORMAT, v: 2, exported: new Date().toISOString(), vaults: packed });
  }
  function readPackage(text) {
    let p;
    try { p = JSON.parse(text); } catch (e) { throw new Error('That file is not a Vault Notes package.'); }
    if (!p || p.format !== FORMAT) throw new Error('That file is not a Vault Notes package.');
    if (p.v !== 1 && p.v !== 2) throw new Error('That package was made by a newer version of the app.');
    return p.vaults.map(v => ({
      vault: {
        id: v.id, name: v.name, created: v.created, hint: typeof v.hint === 'string' ? v.hint.slice(0, 120) : '', header: headerIn(v.header),
        ...(v.meta ? { meta: { mt: v.meta.mt, dv: v.meta.dv, sig: unb64(v.meta.sig) } } : {}),
        ...(recIn(v.rec) ? { rec: recIn(v.rec) } : {}),
        ...(typeof v.dropboxKey === 'string' ? { dropboxKey: v.dropboxKey.replace(/[^a-z0-9]/gi, '').slice(0, 40) } : {}),
      },
      items: v.items.map(r => itemIn(r, v.id)),
    }));
  }

  return { KDF_ITER, PBKDF, ARGON, setArgon2, upgradeKdf, uuid, rand, b64, unb64, skEncode, skDecode, skResolve, createVault, openVault, changePassphrase, changeSecretKey, closeSession, recMake, recRead, recSet, recSign, recVerify, recOpen,
    sealItem, openItem, sealJSON, openJSON, pinWrap, pinUnwrap, bioWrapMK, bioUnwrapMK, bioWrapSK, bioUnwrapSK, packVault, makePackage, readPackage,
    stretch, defaultKdf, signItem, verifyItem, signMeta, verifyMeta, metaOut, metaIn, headerOut, conflictId, vaultBytes, sealLocal, openLocal, itemOut, itemIn };
})();
if (typeof module !== 'undefined') module.exports = VN;
