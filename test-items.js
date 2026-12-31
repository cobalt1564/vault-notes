// What can be put in a note, in a real browser: photos are cleaned on the way in.
const { chromium } = require('/opt/npm-tools/node_modules/playwright');
const fs = require('fs'), http = require('http'), path = require('path'), assert = require('assert');
(async () => {
  const html = fs.readFileSync(__dirname + '/index.html'), server = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(html); }).listen(0), url = 'http://localhost:' + server.address().port + '/';
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] }), errors = [], step = s => console.log('ok  ', s), PASS = 'lamp river cactus violin orbit mango';
  const c = await browser.newContext({ viewport: { width: 390, height: 844 } }); await c.route('https://**', r => r.abort()); const p = await c.newPage(); p.setDefaultTimeout(20000); p.on('pageerror', e => errors.push(String(e))); await p.goto(url);
  await p.click('#new-vault'); await p.fill('#cv-name', 'Items'); await p.fill('#cv-pass', PASS); await p.fill('#cv-pass2', PASS); await p.click('#cv-go'); await p.waitForSelector('#rc-sk'); await p.check('#rc-chk'); await p.click('#rc-go'); await p.waitForSelector('#new-note');
  const saved = () => p.waitForFunction(() => document.querySelector('#ed-status')?.textContent === 'Saved and encrypted');
  const d = fs.mkdtempSync(path.join(require('os').tmpdir(), 'vni-'));
  require('child_process').execFileSync('python3', ['-c', `
import sys, os
from PIL import Image
d = sys.argv[1]; im = Image.radial_gradient('L').resize((300, 180)).convert('RGB')
ex = Image.Exif(); ex[0x010F] = 'Apple'; ex[0x0110] = 'iPhone 15 Pro'; ex[0x0112] = 6; ex[0x013B] = 'SECRETNAME'
gps = ex.get_ifd(0x8825); gps[1] = 'N'; gps[2] = (51.0, 30.0, 26.0)
im.save(os.path.join(d, 'holiday.jpg'), exif=ex); im.save(os.path.join(d, 'pic.bmp')); im.save(os.path.join(d, 'anim.gif'))
open(os.path.join(d, 'broken.jpg'), 'w').write('not a picture'); open(os.path.join(d, 'plain.txt'), 'w').write('hello')`, d]);
  const add = async names => { const n = await p.locator('#ed-atts .arow').count(); await p.setInputFiles('#att-file', names.map(f => path.join(d, f))); await p.waitForFunction(k => document.querySelectorAll('#ed-atts .arow').length === k, n + names.length); await saved(); };
  const held = () => p.evaluate(async () => Promise.all(E.note.atts.map(async a => { const b = await VN.openItem(S.session, await Store.get(a.id)); return { name: a.name, mime: a.mime, size: a.size, len: b.length, bytes: Array.from(b) }; })));
  await p.click('#new-note'); await p.fill('#ed-title', 'Photos'); await saved(); await p.click('summary:has-text("Files and photos")');
  await add(['holiday.jpg', 'pic.bmp', 'anim.gif', 'broken.jpg', 'plain.txt']);
  assert(/broken.jpg could not be cleaned/.test(await p.textContent('#toast')));
  let h = await held(); const by = n => h.find(x => x.name === n), raw = n => fs.readFileSync(path.join(d, n));
  assert.deepStrictEqual(h.map(x => x.name), ['holiday.jpg', 'pic.jpg', 'anim.gif', 'broken.jpg', 'plain.txt']);
  assert(raw('holiday.jpg').includes('SECRETNAME')); assert(!Buffer.from(by('holiday.jpg').bytes).includes('SECRETNAME') && !Buffer.from(by('holiday.jpg').bytes).includes('iPhone'));
  for (const x of h) assert.strictEqual(x.size, x.len); assert.strictEqual(by('pic.jpg').mime, 'image/jpeg'); for (const n of ['anim.gif', 'broken.jpg', 'plain.txt']) assert(Buffer.from(by(n).bytes).equals(raw(n)), n + ' is kept as it was');
  step('photos are cleaned as they are added; other files are untouched; one that cannot be read is kept and said so');
  await p.click('#settings'); assert(await p.isChecked('#set-clean')); await p.uncheck('#set-clean'); await p.evaluate(() => document.querySelector('#modal-root').replaceChildren());
  if (!(await p.locator('#att-file').count())) await p.click('#ed-mode'); if (!(await p.isVisible('#ed-atts'))) await p.click('summary:has-text("Files and photos")');
  await add(['holiday.jpg']); h = await held(); assert(Buffer.from(h[h.length - 1].bytes).equals(raw('holiday.jpg'))); step('the switch in Settings keeps photos exactly as they are');
  // MORE
  assert.deepStrictEqual(errors, []); console.log('ALL ITEM TESTS PASSED'); await browser.close(); server.close(); process.exit(0);
})().catch(e => { console.error('FAIL', e.message, (e.stack.split('\n').filter(l => /test-/.test(l))[0])); process.exit(1); });
