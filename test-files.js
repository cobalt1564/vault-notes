// Tests for the encrypted archive format used by the Files tab.
global.VN = require('./core.js');
const Arc = require('./files.js');
const assert = require('assert');
const hw = require('./vendor/hash-wasm-4.12.0-argon2.umd.min.js');
const fails = async (p, re, label) => { let msg = null; try { await p; } catch (e) { msg = e.message; } assert(msg !== null, label + ' should fail'); if (re) assert(re.test(msg), label + ': unexpected message "' + msg + '"'); };

const bytes = (n, seed) => { const b = new Uint8Array(n); let x = seed >>> 0 || 1; for (let i = 0; i < n; i++) { x = (x * 1664525 + 1013904223) >>> 0; b[i] = x >>> 24; } return b; };
const fileOf = (path, data, piece = 70000) => ({ path, size: data.length, mtime: 1700000000000, stream: async function* () { for (let i = 0; i < data.length; i += piece) yield data.subarray(i, i + piece); } });
const collect = async gen => { const parts = []; for await (const p of gen) parts.push(p); return Buffer.concat(parts); };
const feed = (buf, piece = 50001) => (async function* () { for (let i = 0; i < buf.length; i += piece) yield new Uint8Array(buf.subarray(i, i + piece)); })();
const memSink = () => { const out = new Map(); return { out, file: async meta => { const parts = []; return { write: async u8 => { parts.push(Buffer.from(u8)); }, close: async () => { out.set(meta.path, Buffer.concat(parts)); } }; } }; };
const PASS = 'correct horse battery staple', FAST = { kdf: { alg: VN.PBKDF, iter: 1000 } };

(async () => {
  const text = new TextEncoder().encode('Hello SECRETLINE. '.repeat(5000));
  const big = bytes(3 * 1024 * 1024 + 12345, 7), exact = bytes(1 << 20, 9);
  const files = [fileOf('docs/letter ZEBRAQUARTZ.txt', text), fileOf('photos/2026/scan.bin', big), fileOf('empty.txt', new Uint8Array(0)), fileOf('exact.bin', exact)];

  // round trip, compressed and not, with Argon2id and with the fallback
  VN.setArgon2(({ password, salt, m, t, p }) => hw.argon2id({ password, salt, parallelism: p, iterations: t, memorySize: m, hashLength: 32, outputType: 'binary' }));
  const arc = await collect(Arc.seal(files, PASS));
  assert(arc.subarray(0, 8).toString() === 'VNFILES1'); assert(arc.subarray(12, 200).toString().includes('Argon2id'));
  for (const needle of ['SECRETLINE', 'ZEBRAQUARTZ', 'letter', 'scan.bin', 'photos', 'VNI1']) assert(!arc.includes(needle), 'archive leaks ' + needle);
  let sink = memSink(); const names = await Arc.open(feed(arc), PASS, sink);
  assert.deepStrictEqual(names, ['docs/letter ZEBRAQUARTZ.txt', 'photos/2026/scan.bin', 'empty.txt', 'exact.bin']);
  assert(sink.out.get('docs/letter ZEBRAQUARTZ.txt').equals(Buffer.from(text))); assert(sink.out.get('photos/2026/scan.bin').equals(Buffer.from(big)));
  assert.strictEqual(sink.out.get('empty.txt').length, 0); assert(sink.out.get('exact.bin').equals(Buffer.from(exact)));
  VN.setArgon2(null);
  const plainArc = await collect(Arc.seal(files, PASS, { ...FAST, compress: false }));
  assert(plainArc.length > arc.length, 'compression made the text smaller'); assert(!plainArc.includes('SECRETLINE'));
  sink = memSink(); await Arc.open(feed(plainArc, 999), PASS, sink); assert(sink.out.get('photos/2026/scan.bin').equals(Buffer.from(big)));
  console.log('     sizes: contents', text.length + big.length + exact.length, 'archive', arc.length, 'uncompressed archive', plainArc.length);

  // an archive of nothing, and one whose contents are an exact multiple of the chunk size
  sink = memSink(); assert.deepStrictEqual(await Arc.open(feed(await collect(Arc.seal([], PASS, FAST))), PASS, sink), []);
  const pad = Arc.CHUNK - (8 + JSON.stringify({ files: [{ p: 'a', s: 0, m: 0 }] }).length);
  const fit = bytes(pad + JSON.stringify({ files: [{ p: 'a', s: 0, m: 0 }] }).length - JSON.stringify({ files: [{ p: 'a', s: pad, m: 1700000000000 }] }).length, 3);
  const edge = await collect(Arc.seal([fileOf('a', fit)], PASS, { ...FAST, compress: false }));
  sink = memSink(); await Arc.open(feed(edge), PASS, sink); assert(sink.out.get('a').equals(Buffer.from(fit)));

  // wrong passphrase and every kind of damage is refused
  const small = await collect(Arc.seal([fileOf('a.txt', text), fileOf('b.bin', bytes(2500000, 5))], PASS, { ...FAST, compress: false }));
  await fails(Arc.open(feed(small), 'wrong passphrase', memSink()), /Wrong passphrase/, 'wrong passphrase');
  await fails(Arc.open(feed(Buffer.from('not an archive at all, just text')), PASS, memSink()), /not a Vault Notes encrypted file/, 'not an archive');
  const flip = at => { const b = Buffer.from(small); b[at] ^= 1; return b; };
  await fails(Arc.open(feed(flip(small.length - 5)), PASS, memSink()), /incomplete or was altered|damaged/, 'last chunk altered');
  await fails(Arc.open(feed(flip(Math.floor(small.length / 2))), PASS, memSink()), /damaged|altered/, 'middle altered');
  await fails(Arc.open(feed(flip(20)), PASS, memSink()), /./, 'header altered');
  await fails(Arc.open(feed(small.subarray(0, small.length - 1000)), PASS, memSink()), /incomplete|damaged|altered/, 'cut short mid-chunk');
  // cut exactly at a chunk boundary: every remaining chunk is genuine, but the end is missing
  const hl = small.readUInt32BE(8); let off = 12 + hl; const bounds = []; while (off < small.length) { off += 4 + small.readUInt32BE(off); bounds.push(off); }
  assert(bounds.length >= 3);
  await fails(Arc.open(feed(small.subarray(0, bounds[bounds.length - 2])), PASS, memSink()), /incomplete|altered/, 'cut at a chunk boundary');
  // two chunks swapped
  const c0 = small.subarray(12 + hl, bounds[0]), c1 = small.subarray(bounds[0], bounds[1]);
  await fails(Arc.open(feed(Buffer.concat([small.subarray(0, 12 + hl), c1, c0, small.subarray(bounds[1])])), PASS, memSink()), /./, 'chunks reordered');
  await fails(Arc.open(feed(Buffer.concat([small, Buffer.from('extra')])), PASS, memSink()), /./, 'data added after the end');
  // a chunk from another archive made with the same passphrase cannot be spliced in
  const other = await collect(Arc.seal([fileOf('a.txt', text), fileOf('b.bin', bytes(2500000, 6))], PASS, { ...FAST, compress: false }));
  const ohl = other.readUInt32BE(8); let oo = 12 + ohl; const ob = []; while (oo < other.length) { oo += 4 + other.readUInt32BE(oo); ob.push(oo); }
  await fails(Arc.open(feed(Buffer.concat([small.subarray(0, bounds[0]), other.subarray(ob[0], ob[1]), small.subarray(bounds[1])])), PASS, memSink()), /./, 'chunk spliced from another archive');
  // a file that asks for absurd amounts of memory or work is refused before any work is done
  const evil = Buffer.from(small); const eh = JSON.parse(evil.subarray(12, 12 + hl).toString()); eh.kdf.iter = 99999999;
  const ehb = Buffer.from(JSON.stringify(eh)); const hb = Buffer.alloc(4); hb.writeUInt32BE(ehb.length);
  await fails(Arc.open(feed(Buffer.concat([evil.subarray(0, 8), hb, ehb, evil.subarray(12 + hl)])), PASS, memSink()), /outside what the app accepts/, 'absurd work factor');

  // a cut-short archive: complete files before the cut are reported, the partial one is aborted, not left half-written
  const aborted = []; const trackSink = () => { const out = new Map(); return { out, file: async meta => { const parts = []; return { write: async u8 => { parts.push(Buffer.from(u8)); }, close: async () => { out.set(meta.path, Buffer.concat(parts)); }, abort: async () => { aborted.push(meta.path); } }; } }; };
  const ts = trackSink(); let err = null; try { await Arc.open(feed(small.subarray(0, bounds[bounds.length - 2])), PASS, ts); } catch (e) { err = e; }
  assert.deepStrictEqual(err.extracted, ['a.txt']); assert.deepStrictEqual(aborted, ['b.bin']); assert(ts.out.get('a.txt').equals(Buffer.from(text))); assert(!ts.out.has('b.bin'));

  // a file changing size while it is read is caught
  await fails(collect(Arc.seal([{ path: 'x', size: 10, stream: async function* () { yield new Uint8Array(7); } }], PASS, FAST)), /changed while/, 'file changed');

  // paths cannot escape the folder they are extracted into
  for (const [bad, good] of [['../../etc/passwd', 'etc/passwd'], ['/abs/olute.txt', 'abs/olute.txt'], ['C:\\Windows\\x.dll', 'C_/Windows/x.dll'], ['a/./b/../c.txt', 'a/b/c.txt'], ['nul\u0000l.txt', 'nul_l.txt'], ['', 'file'], ['..', 'file'], ['trailing. /dots...', 'trailing/dots']])
    assert.strictEqual(Arc.safePath(bad), good, JSON.stringify(bad));
  const sneaky = await collect(Arc.seal([fileOf('../../outside.txt', text), fileOf('Outside.TXT', text), fileOf('outside.txt', text)], PASS, FAST));
  sink = memSink(); assert.deepStrictEqual(await Arc.open(feed(sneaky), PASS, sink), ['outside.txt', 'Outside (2).TXT', 'outside (3).txt']);

  // fingerprint: same bytes in any piece sizes give the same value; one changed byte does not
  const fp = async (data, piece) => { const f = Arc.fingerprint(); for (let i = 0; i < data.length; i += piece) await f.push(data.subarray(i, i + piece)); return f.done(); };
  const a = await fp(big, 16384), b2 = await fp(big, 999983), changed = big.slice(); changed[1500000] ^= 1;
  assert.strictEqual(a, b2); assert.notStrictEqual(a, await fp(changed, 16384)); assert(a.endsWith(':' + big.length));
  assert.strictEqual(await fp(new Uint8Array(0), 10), await fp(new Uint8Array(0), 99));

  console.log('ALL FILES-FORMAT TESTS PASSED');
})().catch(e => { console.error('FAIL', e); process.exit(1); });
