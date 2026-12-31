// Public-key encryption and signing, cross-checked against Node's own crypto module.
global.VN = require('./core.js');
const Arc = require('./files.js');
{ const src = require('fs').readFileSync(__dirname + '/vendor/noble-post-quantum-0.8.2-mlkem768.min.js', 'utf8'); global.MLKEM = new Function(src + ';return MLKEM')(); }
const PK = require('./pk.js');
const assert = require('assert');
const nc = require('crypto');
const fails = async (p, re, label) => { let msg = null; try { await p; } catch (e) { msg = e.message; } assert(msg !== null, label + ' should fail'); assert(re.test(msg), label + ': unexpected message "' + msg + '"'); };
const collect = async gen => { const parts = []; for await (const p of gen) parts.push(p); return Buffer.concat(parts); };
const fileOf = (path, data) => ({ path, size: data.length, mtime: 0, stream: async function* () { yield data; } });
const memSink = () => { const out = new Map(); return { out, file: async meta => { const parts = []; return { write: async u8 => { parts.push(Buffer.from(u8)); }, close: async () => { out.set(meta.path, Buffer.concat(parts)); } }; } }; };
const feed = buf => (async function* () { yield new Uint8Array(buf); })();
const fastKdf = { kdf: { alg: VN.PBKDF, iter: 1000 } };

(async () => {
  const ann = await PK.create('  Ann Example  '), bob = await PK.create('Bob ✓'), eve = await PK.create('Eve');
  const bobNew = bob.kem; delete bob.kem;       // first, a key made before the quantum-resistant half existed
  assert.strictEqual(ann.name, 'Ann Example'); assert.notStrictEqual(ann.keys, bob.keys);

  // ---- public cards ----
  const card = await PK.card(bob); assert(/^VNK1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[0-9a-f]{4}$/.test(card));
  assert(!card.includes(bob.ecdh.d) && !card.includes(bob.ecdsa.d), 'a card never contains private key material');
  const read = await PK.readCard('Here is my key:\n ' + card.slice(0, 60) + '\n' + card.slice(60) + ' \nthanks');
  assert.strictEqual(read.name, 'Bob ✓'); assert.deepStrictEqual([...read.keys], [...PK.keysOf(bob)]); assert.strictEqual(read.card, card);
  const fp = await PK.fingerprint(read.keys); assert(/^([0-9A-F]{4} ){4}[0-9A-F]{4}$/.test(fp)); assert.notStrictEqual(fp, await PK.fingerprint(PK.keysOf(ann)));
  const typo = card.slice(0, 40) + (card[40] === 'A' ? 'B' : 'A') + card.slice(41);
  await fails(PK.readCard(typo), /typo/, 'a mistyped card'); await fails(PK.readCard('hello'), /not a Vault Notes public key/, 'not a card');
  // a card with a valid check but a point that is not on the curve is refused
  const badKeys = PK.keysOf(bob).slice(); badKeys[10] ^= 1; await fails(PK.card('x', badKeys).then(PK.readCard), /not valid/, 'an off-curve key');

  // ---- encrypting for a key ----
  const data = Buffer.from('the deeds are in the blue folder ✓'.repeat(500));
  const sk = await PK.sealKey(read.keys); assert.strictEqual(sk.head.length, PK.HEAD); assert(PK.isSealed(sk.head));
  const packed = Buffer.concat([Buffer.from(sk.head), await collect(Arc.seal([fileOf('deeds.txt', data)], sk.pass, fastKdf))]);
  assert(!packed.includes('blue folder') && !packed.includes('deeds.txt'));
  const sink = memSink(); await Arc.open(feed(packed.subarray(PK.HEAD)), await PK.openKey(new Uint8Array(packed.subarray(0, PK.HEAD)), bob), sink);
  assert(sink.out.get('deeds.txt').equals(data));
  await fails(PK.openKey(new Uint8Array(packed.subarray(0, PK.HEAD)), eve), /different key/, 'the wrong recipient');
  await fails(PK.openKey(new Uint8Array(packed.subarray(0, 50)), bob), /not encrypted for a key/, 'a cut-off header');
  // even with the recipient id forged to match, another key derives a different key and the contents stay shut
  const forged = new Uint8Array(packed.subarray(0, PK.HEAD)); forged.set(new Uint8Array(nc.createHash('sha256').update(PK.keysOf(eve)).digest()).subarray(0, 8), 8);
  await fails(Arc.open(feed(packed.subarray(PK.HEAD)), await PK.openKey(forged, eve), memSink()), /passphrase|damaged|wrong/i, 'a forged recipient id');
  // a changed one-time key or salt gives a different key
  for (const at of [20, 90]) { const h2 = new Uint8Array(packed.subarray(0, PK.HEAD)); h2[at] ^= 1; let k = null; try { k = await PK.openKey(h2, bob); } catch (e) {} assert.notStrictEqual(k, sk.pass); }
  // two encryptions of the same thing for the same person share nothing
  const sk2 = await PK.sealKey(read.keys); assert.notStrictEqual(sk2.pass, sk.pass); assert(!Buffer.from(sk2.head).subarray(16).equals(Buffer.from(sk.head).subarray(16)));
  // independent derivation with Node's crypto gives the same key
  const ecdh = nc.createECDH('prime256v1'); ecdh.setPrivateKey(Buffer.from(bob.ecdh.d, 'base64url'));
  const shared = ecdh.computeSecret(Buffer.from(sk.head.subarray(16, 81)));
  const info = Buffer.concat([Buffer.from('VaultNotes pk v1'), Buffer.from(sk.head.subarray(16, 81)), Buffer.from(PK.keysOf(bob).subarray(0, 65))]);
  assert.strictEqual(Buffer.from(nc.hkdfSync('sha256', shared, Buffer.from(sk.head.subarray(81, 113)), info, 32)).toString('base64url'), sk.pass);

  // ---- keys with an ML-KEM-768 half ----
  { const old = await PK.fingerprint(PK.keysOf(bob)); bob.kem = bobNew; const c2 = await PK.card(Object.assign(bob, await PK.addKem(bob, bobNew))), r2 = await PK.readCard('key:\n' + c2.match(/.{1,70}/g).join('\n')); assert(c2.startsWith('VNK2.')); assert.strictEqual(r2.name, 'Bob ✓'); assert.strictEqual(r2.kem.length, 1184); assert.strictEqual(r2.card, c2); assert(!c2.includes(bob.kem));
    assert.strictEqual(await PK.fingerprint(r2.keys), old, 'the fingerprint stays the same when a key gets its second half');
    // somebody else's second half under Bob's name is refused, even with the check digits put right
    const f = c2.split('.'), e2 = (await PK.card(eve)).split('.'), mix = async (a, b) => { const body = ['VNK2', f[1], f[2], a, b].join('.'); return body + '.' + nc.createHash('sha256').update(body).digest('hex').slice(0, 4); };
    await fails(mix(e2[3], f[4]).then(PK.readCard), /do not belong together/, 'a swapped half'); await fails(mix(e2[3], e2[4]).then(PK.readCard), /do not belong together/, 'a swapped half with its own signature'); await fails(PK.readCard(c2.slice(0, 900)), /typo|incomplete/, 'a cut-off card');
    const s2 = await PK.sealKey(r2.keys, r2.kem); assert.strictEqual(s2.head.length, PK.HEAD2); assert.strictEqual(PK.headLen(s2.head), PK.HEAD2); assert.strictEqual(PK.headLen(sk.head), PK.HEAD); assert(PK.isSealed(s2.head)); assert.strictEqual(await PK.openKey(s2.head, bob), s2.pass);
    assert.strictEqual(await PK.openKey(new Uint8Array(sk.head), bob), sk.pass, 'things encrypted for the old key still open');
    await fails(PK.openKey(s2.head, eve), /different key/, 'the wrong recipient'); await fails(PK.openKey(s2.head, { ...bob, kem: undefined }), /newer form/, 'a key without its second half'); await fails(PK.openKey(s2.head.subarray(0, 500), bob), /not encrypted for a key/, 'a cut-off header');
    for (const at of [20, 90, 200, 1200]) { const h2 = s2.head.slice(); h2[at] ^= 1; let k = null; try { k = await PK.openKey(h2, bob); } catch (e) {} assert.notStrictEqual(k, s2.pass, 'byte ' + at); }
    // neither half alone is enough: the right ECDH key with another ML-KEM key does not give the key
    assert.notStrictEqual(await PK.openKey(s2.head, { ...bob, kem: eve.kem }), s2.pass);
    // the whole thing again with independent code: OpenSSL's ML-KEM through Python, and Node's ECDH and HKDF
    const py = `
import sys, base64
from cryptography.hazmat.primitives.asymmetric import mlkem
from cryptography.hazmat.primitives import serialization as s
seed, ct = [base64.b64decode(x) for x in sys.argv[1:3]]
k = mlkem.MLKEM768PrivateKey.from_seed_bytes(seed); print(base64.b64encode(k.decapsulate(ct)).decode()); print(base64.b64encode(k.public_key().public_bytes(s.Encoding.Raw, s.PublicFormat.Raw)).decode())`;
    const [ss, pub] = require('child_process').execFileSync('python3', ['-c', py, Buffer.from(PK.unb64u(bob.kem)).toString('base64'), Buffer.from(s2.head.subarray(113)).toString('base64')]).toString().trim().split('\n').map(x => Buffer.from(x, 'base64'));
    assert(pub.equals(Buffer.from(r2.kem)), 'the same public key from the same seed'); const ec = nc.createECDH('prime256v1'); ec.setPrivateKey(Buffer.from(bob.ecdh.d, 'base64url')); const sh = b => nc.createHash('sha256').update(b).digest();
    const inf = Buffer.concat([Buffer.from('VaultNotes pk v2'), Buffer.from(s2.head.subarray(16, 81)), Buffer.from(PK.keysOf(bob).subarray(0, 65)), sh(s2.head.subarray(113)), sh(pub)]);
    assert.strictEqual(Buffer.from(nc.hkdfSync('sha256', Buffer.concat([ss, ec.computeSecret(Buffer.from(s2.head.subarray(16, 81)))]), Buffer.from(s2.head.subarray(81, 113)), inf, 32)).toString('base64url'), s2.pass); }

  // ---- signing ----
  const digest = await PK.shaHex(new Uint8Array(data)); assert.strictEqual(digest, nc.createHash('sha256').update(data).digest('hex'));
  const sig = await PK.sign(ann, digest, 'file'); assert(/^VNSIG1\./.test(sig));
  let v = await PK.verify(' ' + sig.slice(0, 50) + '\n' + sig.slice(50), digest, 'file'); assert(v.ok); assert.deepStrictEqual([...v.keys], [...PK.keysOf(ann)]); assert(Math.abs(v.when - Date.now()) < 60000);
  assert(!(await PK.verify(sig, await PK.shaHex(new Uint8Array(Buffer.concat([data, Buffer.from('!')]))), 'file')).ok, 'changed content');
  assert(!(await PK.verify(sig, digest, 'text')).ok, 'a file signature is not valid as a text signature');
  const parts = sig.split('.');
  assert(!(await PK.verify([parts[0], PK.b64u(PK.keysOf(eve)), parts[2], parts[3]].join('.'), digest, 'file')).ok, 'someone else claiming the signature');
  assert(!(await PK.verify([parts[0], parts[1], parts[2], (parseInt(parts[3], 36) + 1).toString(36)].join('.'), digest, 'file')).ok, 'a changed date');
  await fails(PK.verify('nothing here', digest, 'file'), /No signature/, 'no signature'); await fails(PK.verify('VNSIG1.AAAA.BBBB.1', digest, 'file'), /incomplete/, 'a cut-off signature');
  // Node's crypto accepts the same signature
  const pubKey = nc.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: ann.ecdsa.x, y: ann.ecdsa.y }, format: 'jwk' });
  assert(nc.verify('sha256', Buffer.from('VaultNotes sig v1\nfile\n' + parts[3] + '\n' + digest), { key: pubKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(parts[2], 'base64url')));

  // ---- signed text survives what email does to it ----
  const block = await PK.signText(ann, 'Meet at 9.  \r\nBring the papers.\n\n');
  v = await PK.verifyText(block); assert(v.ok); assert.strictEqual(v.text, 'Meet at 9.\nBring the papers.');
  v = await PK.verifyText('On Tuesday Ann wrote:\r\n' + block.replace(/\n/g, '\r\n').replace('Meet at 9.', 'Meet at 9.   ') + '\r\n-- \r\nsent from my phone'); assert(v.ok, 'line endings and trailing spaces do not matter');
  assert(!(await PK.verifyText(block.replace('at 9', 'at 8'))).ok, 'a changed word');
  assert(!(await PK.verifyText(block.replace('Bring', 'bring'))).ok);
  await fails(PK.verifyText('just some text'), /whole signed block/, 'no block'); await fails(PK.signText(ann, '   \n'), /no text/, 'empty text');
  await fails(PK.signText(ann, 'x\n-----SIGNATURE-----\ny'), /already contains/, 'text containing block markers');
  assert(PK.isSignedText(block) && !PK.isSignedText('hello'));

  console.log('ALL PUBLIC-KEY TESTS PASSED');
})().catch(e => { console.error('PK TEST FAIL:', e); process.exit(1); });
