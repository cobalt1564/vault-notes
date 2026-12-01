// Photo detail removal, checked with Python's imaging library: the hidden details are gone,
// the rotation flag survives, and the picture itself is identical pixel for pixel.
const ImgClean = require('./imgclean.js');
const assert = require('assert');
const fs = require('fs'), path = require('path'), os = require('os'), { execFileSync } = require('child_process');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vni-'));
const py = (code, ...args) => execFileSync('python3', ['-c', code, ...args], { encoding: 'utf8', maxBuffer: 1 << 26 }).trim();

py(`
import sys, os
from PIL import Image, PngImagePlugin
d = sys.argv[1]
im = Image.radial_gradient('L').resize((320, 200)).convert('RGB')
im.putpixel((5, 5), (255, 0, 0))
ex = Image.Exif()
ex[0x010F] = 'Apple'; ex[0x0110] = 'iPhone 15 Pro'; ex[0x0112] = 6; ex[0x0132] = '2026:11:30 09:15:00'; ex[0x013B] = 'Jane Owner SECRETNAME'
gps = ex.get_ifd(0x8825); gps[1] = 'N'; gps[2] = (51.0, 30.0, 26.0); gps[3] = 'W'; gps[4] = (0.0, 7.0, 39.0)
xmp = b'<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF><rdf:Description XMPMARKER="yes"/></rdf:RDF></x:xmpmeta>'
im.save(os.path.join(d, 'a.jpg'), quality=90, exif=ex, comment=b'COMMENTMARKER', xmp=xmp)
im.save(os.path.join(d, 'prog.jpg'), quality=85, exif=ex, progressive=True)
im.save(os.path.join(d, 'plain.jpg'), quality=90)
ex1 = Image.Exif(); ex1[0x0110] = 'UprightCam'; ex1[0x0112] = 1
im.save(os.path.join(d, 'upright.jpg'), exif=ex1)
open(os.path.join(d, 'motion.jpg'), 'wb').write(open(os.path.join(d, 'a.jpg'), 'rb').read() + b'ftypmp42' + b'VIDEOMARKER' * 3000)
info = PngImagePlugin.PngInfo(); info.add_text('Author', 'Jane Owner SECRETNAME'); info.add_itxt('Description', 'ITXTMARKER'); info.add_text('Software', 'ZTXTMARKER' * 40, zip=True)
im.save(os.path.join(d, 'a.png'), pnginfo=info, exif=ex)
im.save(os.path.join(d, 'a.webp'), quality=80, exif=ex, xmp=xmp)
im.save(os.path.join(d, 'lossless.webp'), lossless=True, exif=ex)
im.save(os.path.join(d, 'plain.webp'), quality=80)
im.save(os.path.join(d, 'a.gif'))
`, tmp);

const inspect = f => JSON.parse(py(`
import sys, json, hashlib
from PIL import Image
im = Image.open(sys.argv[1]); im.load()
ex = im.getexif()
print(json.dumps({'tags': sorted(int(k) for k in ex.keys()), 'gps': bool(ex.get_ifd(0x8825)), 'orientation': ex.get(0x0112), 'info': sorted(str(k) for k in im.info.keys()),
  'pixels': hashlib.sha256(im.convert('RGB').tobytes()).hexdigest(), 'size': list(im.size), 'comment': 'comment' in im.info}))`, f));
const clean = name => { const src = fs.readFileSync(path.join(tmp, name)); const r = ImgClean.strip(new Uint8Array(src)); const out = path.join(tmp, 'clean-' + name); fs.writeFileSync(out, r.out); return { r, src, out, buf: Buffer.from(r.out), before: inspect(path.join(tmp, name)), after: inspect(out) }; };
const MARKERS = ['SECRETNAME', 'iPhone', 'Apple', 'COMMENTMARKER', 'XMPMARKER', 'ITXTMARKER', 'VIDEOMARKER', '2026:11:30'];
const noLeaks = (c, label) => { for (const m of MARKERS) assert(!c.buf.includes(m), label + ' still contains ' + m); };

// JPEG with location, camera, date, author, XMP and a comment, stored sideways
let c = clean('a.jpg');
assert(c.before.gps && c.before.tags.length >= 5 && c.before.comment); noLeaks(c, 'a.jpg');
assert.deepStrictEqual(c.after.tags, [0x0112], 'only the rotation flag remains'); assert.strictEqual(c.after.orientation, 6); assert(!c.after.gps && !c.after.comment);
assert.strictEqual(c.after.pixels, c.before.pixels, 'picture is identical'); assert(c.r.keptRotation && c.r.removed > 0);
for (const want of ['location', 'camera model (Apple iPhone 15 Pro)', 'date and time taken', 'a text comment', 'editing history']) assert(c.r.found.includes(want), 'reports ' + want + ': ' + c.r.found);
// cleaning twice changes nothing more
const again = ImgClean.strip(c.r.out); assert(Buffer.from(again.out).equals(c.buf)); assert.deepStrictEqual(again.found.filter(f => f !== 'camera and capture details'), []);

// progressive JPEG (several scans) and one with a video clip stuck on the end
c = clean('prog.jpg'); noLeaks(c, 'prog.jpg'); assert.strictEqual(c.after.pixels, c.before.pixels); assert.strictEqual(c.after.orientation, 6);
c = clean('motion.jpg'); noLeaks(c, 'motion.jpg'); assert.strictEqual(c.after.pixels, c.before.pixels); assert(c.r.found.some(f => f.startsWith('data attached after the picture'))); assert(c.buf.length < 40000);
assert(c.buf.subarray(c.buf.length - 2).equals(Buffer.from([0xff, 0xd9])), 'ends exactly at the end of the picture');
// nothing to remove, and an upright photo gets no rotation flag added
c = clean('plain.jpg'); assert.deepStrictEqual(c.r.found, []); assert(c.buf.equals(c.src));
c = clean('upright.jpg'); assert.deepStrictEqual(c.after.tags, []); assert(!c.r.keptRotation); assert(!c.buf.includes('UprightCam'));

// PNG text blocks of all three kinds and embedded EXIF
c = clean('a.png'); noLeaks(c, 'a.png'); assert(!c.buf.includes('Author') && !c.buf.includes('eXIf') && !c.buf.includes('tEXt') && !c.buf.includes('iTXt') && !c.buf.includes('zTXt'));
assert.strictEqual(c.after.pixels, c.before.pixels); assert(c.r.found.includes('location')); assert.deepStrictEqual(c.after.tags, []);
assert(!c.after.info.includes('Author') && !c.after.info.includes('Description') && c.before.info.includes('Author'));

// WebP, lossy and lossless
for (const f of ['a.webp', 'lossless.webp']) {
  c = clean(f); noLeaks(c, f); assert.strictEqual(c.after.pixels, c.before.pixels, f + ' picture identical'); assert(!c.after.gps && c.after.tags.length === 0, f + ' exif gone');
  assert(!c.after.info.includes('exif') && !c.after.info.includes('xmp')); assert(c.r.found.includes('location'));
  assert.strictEqual(c.buf.readUInt32LE(4), c.buf.length - 8, 'file size field is correct');
}
c = clean('plain.webp'); assert.deepStrictEqual(c.r.found, []); assert.strictEqual(c.after.pixels, c.before.pixels);

// anything the cleaner does not recognise is dropped, not kept: provenance records, private blocks, embedded previews
const crcT = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc = b => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const td = Buffer.concat([Buffer.from(type), data]), o = Buffer.alloc(8 + td.length); o.writeUInt32BE(data.length, 0); td.copy(o, 4); o.writeUInt32BE(crc(td), 4 + td.length); return o; };
const plainPng = fs.readFileSync(path.join(tmp, 'clean-a.png')), iend = plainPng.length - 12;
fs.writeFileSync(path.join(tmp, 'extra.png'), Buffer.concat([plainPng.subarray(0, 33), chunk('caBX', Buffer.from('PROVENANCEMARKER signed by Jane')), chunk('prVW', Buffer.from('PRIVATEMARKER')), plainPng.subarray(33, iend), plainPng.subarray(iend)]));
c = clean('extra.png'); assert(!c.buf.includes('PROVENANCEMARKER') && !c.buf.includes('PRIVATEMARKER')); assert.strictEqual(c.after.pixels, c.before.pixels);
assert(c.r.found.includes('content credentials (who made or edited it)') && c.r.found.includes('other embedded data')); assert(c.buf.equals(plainPng), 'back to exactly the clean picture');
const wp = fs.readFileSync(path.join(tmp, 'clean-a.webp')), extra = Buffer.concat([Buffer.from('C2PA'), Buffer.from([16, 0, 0, 0]), Buffer.from('PROVENANCEMARKER')]);
const wp2 = Buffer.concat([wp, extra]); wp2.writeUInt32LE(wp2.length - 8, 4); fs.writeFileSync(path.join(tmp, 'extra.webp'), wp2);
c = clean('extra.webp'); assert(!c.buf.includes('PROVENANCEMARKER')); assert.strictEqual(c.after.pixels, c.before.pixels); assert(c.buf.equals(wp));
const pj = fs.readFileSync(path.join(tmp, 'plain.jpg')), jfxx = Buffer.concat([Buffer.from([0xff, 0xe0, 0x00, 0x18]), Buffer.from('JFXX\0\x13THUMBMARKER12345')]);
fs.writeFileSync(path.join(tmp, 'thumb.jpg'), Buffer.concat([pj.subarray(0, 20), jfxx, pj.subarray(20)]));
assert.strictEqual(pj.readUInt16BE(4), 16, 'test assumes a standard 16-byte JFIF header');
c = clean('thumb.jpg'); assert(!c.buf.includes('THUMBMARKER')); assert(c.buf.equals(pj)); assert(c.r.found.includes('an embedded preview picture'));

// formats not handled, and damaged files
assert.strictEqual(ImgClean.strip(new Uint8Array(fs.readFileSync(path.join(tmp, 'a.gif')))), null);
assert.strictEqual(ImgClean.strip(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13])), null);
const jpg = fs.readFileSync(path.join(tmp, 'a.jpg'));
assert.throws(() => ImgClean.strip(new Uint8Array(jpg.subarray(0, 60))), /not a readable JPEG/);
assert.throws(() => ImgClean.strip(new Uint8Array(fs.readFileSync(path.join(tmp, 'a.png')).subarray(0, 100))), /not a readable PNG/);
// hostile lengths inside the hidden data must not hang or crash the reader
const evil = Buffer.from(jpg); const at = evil.indexOf('Exif'); for (let i = at + 14; i < at + 60; i++) evil[i] = 0xff;
const er = ImgClean.strip(new Uint8Array(evil)); assert(er && !Buffer.from(er.out).includes('SECRETNAME'));

console.log('ALL PHOTO-CLEANING TESTS PASSED');
