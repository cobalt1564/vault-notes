// Public-key encryption and signing, cross-checked against Node's own crypto module.
global.VN = require('./core.js');
const Arc = require('./files.js');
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
