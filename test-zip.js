// Standard zip support, cross-checked against other software: the system's unzip and zip tools,
// Python's zipfile, and pyzipper (an independent implementation of AES-encrypted zips).
global.VN = require('./core.js');
global.Arc = require('./files.js');
const fs = require('fs'), path = require('path'), os = require('os'), { execFileSync } = require('child_process');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vnz-'));
fs.copyFileSync(path.join(__dirname, 'vendor', 'zip.js-2.8.61-core.min.js'), path.join(tmp, 'zip.cjs'));
global.zip = require(path.join(tmp, 'zip.cjs'));
const Zips = require('./zips.js');
const assert = require('assert');
const fails = async (p, re, label) => { let msg = null; try { await p; } catch (e) { msg = e.message; } assert(msg !== null, label + ' should fail'); assert(re.test(msg), label + ': unexpected message "' + msg + '"'); };
const bytes = (n, seed) => { const b = Buffer.alloc(n); let x = seed >>> 0 || 1; for (let i = 0; i < n; i++) { x = (x * 1664525 + 1013904223) >>> 0; b[i] = x >>> 24; } return b; };
const fileOf = (p, data, piece = 70000) => ({ path: p, size: data.length, mtime: 1700000000000, stream: async function* () { for (let i = 0; i < data.length; i += piece) yield new Uint8Array(data.subarray(i, i + piece)); } });
const makeZip = async (files, opts) => { const parts = []; await Zips.make(files, { write: async c => { parts.push(Buffer.from(c)); } }, opts); return Buffer.concat(parts); };
const memSink = () => { const out = new Map(), aborted = []; return { out, aborted, file: async meta => { const parts = []; return { write: async u8 => { parts.push(Buffer.from(u8)); }, close: async () => { out.set(meta.path, Buffer.concat(parts)); }, abort: async () => { aborted.push(meta.path); } }; } }; };
const openZip = async (buf, pass) => { const info = await Zips.inspect(new Blob([buf])); const sink = memSink(); const names = await Zips.extract(info, pass, sink); return { info, names, out: sink.out }; };
const py = (code, ...args) => execFileSync('python3', ['-c', code, ...args], { encoding: 'utf8' }).trim();
const PASS = 'correct horse battery staple';

(async () => {
  const text = Buffer.from('Hello SECRETLINE. '.repeat(4000)), big = bytes(2 * 1024 * 1024 + 77, 3);
  const files = [fileOf('docs/letter ZEBRAQUARTZ.txt', text), fileOf('scan.bin', big), fileOf('empty.txt', Buffer.alloc(0))];
  const check = r => { assert(r.out.get('docs/letter ZEBRAQUARTZ.txt').equals(text)); assert(r.out.get('scan.bin').equals(big)); assert.strictEqual(r.out.get('empty.txt').length, 0); };

  // plain zip: opens here and in the system's unzip
  const plain = await makeZip(files, {}); const pz = path.join(tmp, 'plain.zip'); fs.writeFileSync(pz, plain);
  let r = await openZip(plain, null); assert(!r.info.encrypted); check(r); assert(plain.length < text.length + big.length);
  assert(execFileSync('unzip', ['-p', pz, 'docs/letter ZEBRAQUARTZ.txt']).equals(text)); assert(execFileSync('unzip', ['-p', pz, 'scan.bin'], { maxBuffer: 1 << 26 }).equals(big));
  assert(/No errors detected/.test(execFileSync('unzip', ['-t', pz], { encoding: 'utf8' })));

  // AES-256 zip: contents hidden, names visible; opens in an independent AES-zip implementation
  const aes = await makeZip(files, { pass: PASS }); const az = path.join(tmp, 'aes.zip'); fs.writeFileSync(az, aes);
  assert(!aes.includes('SECRETLINE')); assert(aes.includes('ZEBRAQUARTZ'), 'a standard encrypted zip leaves names readable');
  r = await openZip(aes, PASS); assert(r.info.encrypted && !r.info.wrapped); check(r);
  await fails(openZip(aes, 'wrong passphrase'), /Wrong passphrase/, 'wrong zip passphrase');
  const pyRead = `import sys,pyzipper,hashlib
z=pyzipper.AESZipFile(sys.argv[1]); z.setpassword(sys.argv[2].encode())
print(';'.join(n+'='+hashlib.sha256(z.read(n)).hexdigest() for n in sorted(z.namelist())))`;
  const sha = b => require('crypto').createHash('sha256').update(b).digest('hex');
  const want = ['docs/letter ZEBRAQUARTZ.txt=' + sha(text), 'empty.txt=' + sha(Buffer.alloc(0)), 'scan.bin=' + sha(big)].join(';');
  assert.strictEqual(py(pyRead, az, PASS), want, 'pyzipper reads the AES zip made here');

  // names hidden: one encrypted entry that is itself a zip; other software opens it in two steps
  const hid = await makeZip(files, { pass: PASS, hide: true }); const hz = path.join(tmp, 'hidden.zip'); fs.writeFileSync(hz, hid);
  for (const n of ['SECRETLINE', 'ZEBRAQUARTZ', 'letter', 'scan.bin', 'empty.txt']) assert(!hid.includes(n), 'hidden-names zip leaks ' + n);
  r = await openZip(hid, PASS); assert(r.info.wrapped && r.info.count === 1); check(r); assert.deepStrictEqual(r.names, ['docs/letter ZEBRAQUARTZ.txt', 'scan.bin', 'empty.txt']);
  await fails(openZip(hid, 'nope'), /Wrong passphrase/, 'wrong passphrase on hidden zip');
  const innerPath = path.join(tmp, 'inner.zip');
  py(`import sys,pyzipper
z=pyzipper.AESZipFile(sys.argv[1]); z.setpassword(sys.argv[2].encode()); assert z.namelist()==['contents.zip']; open(sys.argv[3],'wb').write(z.read('contents.zip'))`, hz, PASS, innerPath);
  assert(execFileSync('unzip', ['-p', innerPath, 'docs/letter ZEBRAQUARTZ.txt']).equals(text), 'two-step open in other software works');

  // zips made by other software open here: plain, AES (pyzipper), and the old password scheme (system zip -P)
  const src = path.join(tmp, 'src'); fs.mkdirSync(path.join(src, 'sub'), { recursive: true }); fs.writeFileSync(path.join(src, 'a.txt'), text); fs.writeFileSync(path.join(src, 'sub', 'b.bin'), big);
  execFileSync('zip', ['-q', '-r', path.join(tmp, 'sys.zip'), '.'], { cwd: src });
  r = await openZip(fs.readFileSync(path.join(tmp, 'sys.zip')), null); assert(r.out.get('a.txt').equals(text) && r.out.get('sub/b.bin').equals(big));
  execFileSync('zip', ['-q', '-r', '-P', PASS, path.join(tmp, 'old.zip'), '.'], { cwd: src });
  r = await openZip(fs.readFileSync(path.join(tmp, 'old.zip')), PASS); assert(r.info.encrypted && r.out.get('sub/b.bin').equals(big));
  await fails(openZip(fs.readFileSync(path.join(tmp, 'old.zip')), 'nope'), /Wrong passphrase/, 'wrong passphrase, old scheme');
  py(`import sys,pyzipper
z=pyzipper.AESZipFile(sys.argv[1],'w',compression=pyzipper.ZIP_DEFLATED,encryption=pyzipper.WZ_AES); z.setpassword(sys.argv[2].encode()); z.write(sys.argv[3],'a.txt'); z.write(sys.argv[4],'sub/b.bin'); z.close()`,
    path.join(tmp, 'pyaes.zip'), PASS, path.join(src, 'a.txt'), path.join(src, 'sub', 'b.bin'));
  r = await openZip(fs.readFileSync(path.join(tmp, 'pyaes.zip')), PASS); assert(r.out.get('a.txt').equals(text) && r.out.get('sub/b.bin').equals(big));

  // a zip built to write outside the chosen folder is refused outright; duplicate names do not overwrite each other
  const craft = (name, ...entries) => py(`import sys,zipfile
z=zipfile.ZipFile(sys.argv[1],'w')
for n in sys.argv[2:]: z.writestr(n,n)
z.close()`, path.join(tmp, name), ...entries);
  craft('evil1.zip', 'fine.txt', '../../escape.txt'); craft('evil2.zip', '/abs/olute.txt');
  for (const f of ['evil1.zip', 'evil2.zip']) await fails(Zips.inspect(new Blob([fs.readFileSync(path.join(tmp, f))])), /refused.*outside the folder/, f);
  craft('dups.zip', 'same.txt', 'SAME.txt', 'dir/x.txt');
  r = await openZip(fs.readFileSync(path.join(tmp, 'dups.zip')), null);
  assert.deepStrictEqual(r.names, ['same.txt', 'SAME (2).txt', 'dir/x.txt']); assert.strictEqual(r.out.get('SAME (2).txt').toString(), 'SAME.txt');

  // not a zip, and a damaged zip
  await fails(Zips.inspect(new Blob([Buffer.from('this is not a zip file at all')])), /could not be read/, 'not a zip');
  const broken = Buffer.from(plain); for (let i = 200; i < 260; i++) broken[i] ^= 0xff;
  let err = null; const bs = memSink(); try { await Zips.extract(await Zips.inspect(new Blob([broken])), null, bs); } catch (e) { err = e; }
  assert(err && /damaged/.test(err.message), 'damaged contents are reported'); assert(bs.aborted.length === 1 && !bs.out.has(bs.aborted[0]), 'no half-written file is kept');

  console.log('     sizes: contents', text.length + big.length, 'plain zip', plain.length, 'AES zip', aes.length, 'names-hidden zip', hid.length);
  console.log('ALL ZIP TESTS PASSED');
})().catch(e => { console.error('FAIL', e); process.exit(1); });
