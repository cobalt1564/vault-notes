// The Tools tab in a real browser, plus the pure functions behind it.
const { chromium } = require('/opt/npm-tools/node_modules/playwright');
const assert = require('assert');
const fs = require('fs'), path = require('path'), http = require('http'), crypto = require('crypto');
const Tools = require('./tools.js');
const WORDS = JSON.parse(fs.readFileSync(path.join(__dirname, 'vendor', 'eff-large-wordlist.json'), 'utf8'));
const bytes = (n, seed) => { const b = Buffer.alloc(n); let x = seed >>> 0 || 1; for (let i = 0; i < n; i++) { x = (x * 1664525 + 1013904223) >>> 0; b[i] = x >>> 24; } return b; };
const sha = b => crypto.createHash('sha256').update(b).digest('hex');

(async () => {
  const step = s => console.log('ok  ', s);
  // ---- pure functions ----
  assert.strictEqual(WORDS.length, 7776); assert.strictEqual(new Set(WORDS).size, 7776); assert(WORDS.every(w => /^[a-z-]{3,9}$/.test(w)));
  const counts = new Array(6).fill(0); for (let i = 0; i < 60000; i++) counts[Tools.pick(6)]++;
  const chi = counts.reduce((s, c) => s + (c - 10000) ** 2 / 10000, 0); assert(chi < 25, 'pick() is evenly spread, chi-square ' + chi.toFixed(1));
  for (let i = 0; i < 2000; i++) { const v = Tools.pick(7776); assert(Number.isInteger(v) && v >= 0 && v < 7776); }
  const p6 = Tools.passphrase(WORDS, 6); assert.strictEqual(p6.text.split(' ').length, 6); assert(p6.text.split(' ').every(w => WORDS.includes(w))); assert(Math.abs(p6.bits - 77.55) < 0.01);
  const p4 = Tools.passphrase(WORDS, 4, { sep: '-', capital: true, digit: true }); assert(/^([A-Z][a-z-]+-){4}\d\d$/.test(p4.text) || p4.text.split('-').length >= 5, p4.text); assert(Math.abs(p4.bits - (4 * Math.log2(7776) + Math.log2(100))) < 0.01);
  const seen = new Set(); for (let i = 0; i < 300; i++) seen.add(Tools.passphrase(WORDS, 6).text); assert.strictEqual(seen.size, 300, 'no repeats');
  assert.strictEqual(Tools.normHex('SHA256: AB:CD ef-01'), 'abcdef01');
  step('word list is intact; random choice is unbiased; passphrases use only listed words and report the right strength');

  const html = fs.readFileSync(path.join(__dirname, 'index.html'));
  const server = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(html); }).listen(0);
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const page = await (await browser.newContext({ viewport: { width: 420, height: 900 } })).newPage(); const errors = [];
  page.on('pageerror', e => errors.push(String(e))); page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto('http://localhost:' + server.address().port + '/'); await page.waitForSelector('#new-vault');
  assert.deepStrictEqual(await page.$$eval('.tab', t => t.map(x => x.textContent)), ['Notes', 'Files', 'Send', 'Tools']);
  const fits = async () => assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no sideways scrolling at phone width');
  for (const t of ['files', 'send', 'tools']) { await page.click('#tab-' + t); await fits(); }

  // ---- passphrase generator ----
  await page.click('#open-passphrase'); await page.waitForSelector('#pg-out');
  const read = () => page.textContent('#pg-out');
  let a = await read(); assert.strictEqual(a.split(' ').length, 6); assert(a.split(' ').every(w => WORDS.includes(w))); assert((await page.textContent('#pg-bits')).includes('78 bits'));
  await page.click('#pg-new'); const b = await read(); assert.notStrictEqual(a, b);
  await page.evaluate(() => { const r = document.querySelector('#pg-n'); r.value = 4; r.dispatchEvent(new Event('change')); });
  await page.waitForFunction(() => document.querySelector('#pg-out').textContent.split(' ').length === 4); assert((await page.getAttribute('#pg-bits', 'class')).includes('warn'));
  await page.selectOption('#pg-sep', '-'); await page.check('#pg-cap'); await page.check('#pg-dig');
  await page.waitForFunction(() => /\d\d$/.test(document.querySelector('#pg-out').textContent)); assert(/^[A-Z]/.test(await read()) && (await read()).includes('-') && !(await read()).includes(' '));
  await fits(); await page.click('#tool-back'); await page.waitForSelector('#open-fingerprint');
  step('generator shows a six-word passphrase with its strength, and follows the length, separator, capital and number options');

  // ---- fingerprint checker ----
  await page.click('#open-fingerprint');
  const f1 = bytes(6 * 1024 * 1024 + 5, 3), f2 = Buffer.from(f1), f3 = Buffer.from(f1); f3[4000000] ^= 1;
  await page.setInputFiles('#fpz-add', [{ name: 'download.iso', mimeType: 'x', buffer: f1 }, { name: 'copy.iso', mimeType: 'x', buffer: f2 }]);
  await page.waitForSelector('#fpz-pair', { timeout: 60000 });
  assert.strictEqual(await page.textContent('#fpz-hex-0'), sha(f1)); assert.strictEqual(await page.textContent('#fpz-hex-1'), sha(f1)); assert((await page.textContent('#fpz-pair')).includes('identical'));
  await page.fill('#fpz-expect', 'SHA256: ' + sha(f1).toUpperCase().match(/.{4}/g).join(' ')); await page.dispatchEvent('#fpz-expect', 'change');
  await page.waitForSelector('#fpz-match-0'); assert((await page.textContent('#fpz-match-0')).startsWith('Matches'));
  await page.click('#fpz-clear'); await page.setInputFiles('#fpz-add', [{ name: 'a.iso', mimeType: 'x', buffer: f1 }, { name: 'tampered.iso', mimeType: 'x', buffer: f3 }]);
  await page.waitForSelector('#fpz-pair', { timeout: 60000 }); assert((await page.textContent('#fpz-pair')).includes('different')); assert.strictEqual(await page.textContent('#fpz-hex-1'), sha(f3));
  await page.fill('#fpz-expect', sha(f1)); await page.dispatchEvent('#fpz-expect', 'change'); await page.waitForSelector('#fpz-match-1');
  assert((await page.textContent('#fpz-match-1')).includes('NOT match')); assert((await page.textContent('#fpz-match-0')).startsWith('Matches'));
  await page.click('#fpz-clear'); await page.setInputFiles('#fpz-add', [{ name: 'empty', mimeType: 'x', buffer: Buffer.alloc(0) }]); await page.waitForSelector('#fpz-hex-0');
  assert.strictEqual(await page.textContent('#fpz-hex-0'), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'); await fits();
  step('fingerprints of 6 MB files match an independent SHA-256; identical, altered and expected-value cases are all reported correctly');

  // ---- suggested passphrase when creating a vault ----
  await page.click('#tab-notes'); await page.click('#new-vault'); await page.fill('#cv-name', 'Suggested'); await page.click('#cv-suggest');
  const sug = await page.textContent('#cv-suggested'); assert.strictEqual(sug.split(' ').length, 6); assert(await page.isVisible('#cv-suggested'));
  assert.strictEqual(await page.inputValue('#cv-pass'), sug); assert.strictEqual(await page.inputValue('#cv-pass2'), sug);
  await page.click('#cv-go'); await page.waitForSelector('#rc-sk'); await page.check('#rc-chk'); await page.click('#rc-go'); await page.waitForSelector('#new-note');
  await page.click('#lock'); await page.click('[data-open]'); await page.fill('#ul-pass', sug); await page.click('#ul-go'); await page.waitForSelector('#new-note');
  step('"Suggest a strong one" fills and shows a six-word passphrase that then opens the vault');

  // ---- splitting a secret ----
  await page.click('#to-files'); await page.click('#tab-tools'); await page.click('#open-split');
  const SECRET = 'bank safe combination 31-07-22 \u2713';
  await page.fill('#ks-secret', SECRET); await page.selectOption('#ks-n', '3'); await page.selectOption('#ks-k', '2'); await page.click('#ks-split'); await page.waitForSelector('#ks-pieces');
  const pcs = [await page.inputValue('#ks-piece-0'), await page.inputValue('#ks-piece-1'), await page.inputValue('#ks-piece-2')];
  assert(pcs.every(p => p.startsWith('VNS2.') && !p.includes('31-07-22'))); assert.strictEqual(new Set(pcs.map(p => p.split('.')[1])).size, 1);
  assert.strictEqual(await page.locator('#ks-secret').count(), 0, 'the secret is cleared from the screen once split');
  await page.fill('#ks-join', pcs[2]); await page.click('#ks-rejoin'); await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('needs 2 different pieces'));
  await page.fill('#ks-join', pcs[2] + '\n\n' + pcs[0]); await page.click('#ks-rejoin'); await page.waitForSelector('#ks-result'); assert.strictEqual(await page.inputValue('#ks-result'), SECRET);
  assert.strictEqual(await Tools.joinShares(pcs[1] + ' ' + pcs[2]), SECRET, 'pieces made in the browser rejoin outside it');
  await page.click('#ks-forget'); await page.click('#ks-clear'); await fits();
  // from a vault's settings the Secret Key arrives ready to split, after the passphrase is confirmed
  await page.click('#tab-notes'); await page.click('#settings'); await page.click('#set-split'); await page.fill('#ask-pass', sug); await page.click('.modal button[type=submit]');
  await page.waitForSelector('#ks-secret'); const pre = await page.inputValue('#ks-secret'); assert(/Vault Notes vault "Suggested"\nSecret Key: V1-/.test(pre));
  await page.selectOption('#ks-n', '5'); await page.selectOption('#ks-k', '3'); await page.click('#ks-split'); await page.waitForSelector('#ks-piece-4');
  const five = []; for (let i = 0; i < 5; i++) five.push(await page.inputValue('#ks-piece-' + i));
  assert.strictEqual(await Tools.joinShares([five[4], five[1], five[2]].join('\n')), pre); assert(await page.evaluate(() => !!S.session), 'the vault stays open');
  step('a secret splits into pieces that rejoin only with enough of them; a vault\'s Secret Key can be sent straight to the splitter');

  // ---- photo detail remover ----
  const pdir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'vnp-'));
  require('child_process').execFileSync('python3', ['-c', `
import sys, os
from PIL import Image
d = sys.argv[1]; im = Image.radial_gradient('L').resize((300, 180)).convert('RGB')
ex = Image.Exif(); ex[0x010F] = 'Apple'; ex[0x0110] = 'iPhone 15 Pro'; ex[0x0112] = 6; ex[0x013B] = 'SECRETNAME'
gps = ex.get_ifd(0x8825); gps[1] = 'N'; gps[2] = (51.0, 30.0, 26.0)
im.save(os.path.join(d, 'holiday.jpg'), exif=ex); im.save(os.path.join(d, 'plain.png')); im.save(os.path.join(d, 'anim.gif'))
open(os.path.join(d, 'notes.txt'), 'w').write('not a picture')`, pdir]);
  await page.click('#tab-tools'); if (await page.locator('#tool-back').count()) await page.click('#tool-back'); await page.click('#open-photos');
  await page.setInputFiles('#ph-add', ['holiday.jpg', 'plain.png', 'anim.gif', 'notes.txt'].map(f => path.join(pdir, f)));
  await page.waitForFunction(() => T.ph.items.length === 4 && !T.ph.busy);
  const item = async i => page.textContent('#ph-item-' + i);
  let t0 = await item(0); assert(t0.includes('location') && t0.includes('camera model (Apple iPhone 15 Pro)') && t0.includes('holiday-clean.jpg') && t0.includes('right way round'), t0);
  assert((await item(1)).includes('already clean')); assert((await item(2)).includes('redrawn') && (await item(2)).includes('anim-clean.jpg')); assert((await item(3)).includes('could not be read as a picture'));
  const outs = await page.evaluate(async () => Promise.all(T.ph.items.filter(i => i.blob).map(async i => ({ name: i.out, type: i.blob.type, bytes: Array.from(new Uint8Array(await i.blob.arrayBuffer())) }))));
  const jb = Buffer.from(outs[0].bytes); assert(!jb.includes('SECRETNAME') && !jb.includes('iPhone') && jb.length < fs.statSync(path.join(pdir, 'holiday.jpg')).size);
  assert(Buffer.from(outs[1].bytes).equals(fs.readFileSync(path.join(pdir, 'plain.png')))); assert.strictEqual(outs[2].type, 'image/jpeg'); assert(Buffer.from(outs[2].bytes).subarray(0, 2).equals(Buffer.from([0xff, 0xd8])));
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#ph-save-0')]); assert.strictEqual(dl.suggestedFilename(), 'holiday-clean.jpg');
  assert(await page.locator('#ph-saveall').count()); await fits(); await page.click('#ph-clear'); assert.strictEqual(await page.locator('#ph-item-0').count(), 0);
  step('photos lose their location, camera and author details with the picture untouched; other formats are redrawn; non-pictures are refused');

  // ---- text by QR code, no network ----
  await page.click('#tab-send'); const QT = 'Wi-Fi: café guest ✓\npassword: correct horse 42';
  await page.fill('#t-text', QT); await page.click('#t-qr'); await page.waitForSelector('#qr-show');
  const png = Buffer.from((await page.$eval('#qr-show', c => c.toDataURL('image/png'))).split(',')[1], 'base64'); const qf = path.join(pdir, 'code.png'); fs.writeFileSync(qf, png);
  await fits(); await page.click('#qr-done');
  // a second, separate browser profile reads it from the picture alone
  const page2 = await (await browser.newContext({ viewport: { width: 420, height: 900 } })).newPage(); page2.on('pageerror', e => errors.push(String(e)));
  await page2.goto('http://localhost:' + server.address().port + '/'); await page2.click('#tab-send'); await page2.click('#t-scan'); await page2.waitForSelector('#qr-pick');
  await page2.waitForFunction(() => document.querySelector('#qr-msg').textContent.includes('camera cannot be used'));
  await page2.setInputFiles('#qr-file', path.join(pdir, 'plain.png')); await page2.waitForFunction(() => document.querySelector('#toast').textContent.includes('No QR code was found'));
  await page2.setInputFiles('#qr-file', qf); await page2.waitForSelector('#t-out'); assert.strictEqual(await page2.inputValue('#t-out'), QT); assert((await page2.textContent('#t-card')).includes('Scanned text'));
  await page2.close();
  await page.fill('#t-text', 'x'.repeat(1201)); await page.click('#t-qr'); await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('too long for one QR code'));
  assert.strictEqual(await page.locator('#qr-show').count(), 0);
  await page.fill('#t-text', 'y'.repeat(1200)); await page.click('#t-qr'); await page.waitForSelector('#qr-show'); await page.click('#qr-done'); await page.fill('#t-text', '');
  step('short text crosses between two separate browsers as a QR code, accents and symbols intact; over-long text is refused');

  // ---- two-factor codes inside a note ----
  const KEY = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  await page.click('#tab-notes'); await page.click('#new-note'); await page.fill('#ed-title', 'Email account'); await page.click('summary:has-text("Sensitive fields")'); await page.click('#add-otp');
  await page.waitForFunction(() => document.querySelector('#fc-0').textContent.includes('Enter the setup key'));
  await page.fill('#fv-0', 'not a key 189'); await page.waitForFunction(() => document.querySelector('#fc-0').textContent.includes('not valid'));
  await page.fill('#fl-0', 'Email'); await page.fill('#fv-0', 'gezd gnbv gy3t qojq gezd gnbv gy3t qojq'); await page.waitForFunction(() => /^\d{3} \d{3}  \d+s$/.test(document.querySelector('#fc-0').textContent));
  const near = async () => { const now = Date.now(); return [(await Tools.totp(KEY, now)).code, (await Tools.totp(KEY, now - 30000)).code, (await Tools.totp(KEY, now + 30000)).code]; };
  const shown = (await page.textContent('#fc-0')).slice(0, 7).replace(' ', ''); assert((await near()).includes(shown), 'the code shown matches an independent calculation');
  assert.strictEqual(await page.getAttribute('#fv-0', 'type'), 'password', 'the setup key is hidden by default');
  // a second account, set up from a picture of the QR code a website would show
  const LINK = 'otpauth://totp/bob@example.com?secret=' + KEY + '&issuer=Acme&digits=8&period=60';
  const qpng = Buffer.from((await page.evaluate(t => { const c = document.createElement('canvas'); drawQR(c, t); return c.toDataURL('image/png'); }, LINK)).split(',')[1], 'base64');
  await page.click('#add-otp'); await page.setInputFiles('#fq-1', { name: 'setup.png', mimeType: 'image/png', buffer: qpng });
  await page.waitForFunction(() => /^\d{4} \d{4}  \d+s$/.test((document.querySelector('#fc-1') || {}).textContent || '')); assert.strictEqual(await page.inputValue('#fl-1'), 'Acme: bob@example.com');
  await page.setInputFiles('#fq-1', { name: 'plain.png', mimeType: 'image/png', buffer: fs.readFileSync(path.join(pdir, 'plain.png')) }); await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('No QR code was found'));
  await page.waitForFunction(() => document.querySelector('#ed-status').textContent === 'Saved and encrypted', null, { timeout: 15000 });
  const saved = await page.evaluate(() => [...S.notes.values()].find(n => n.title === 'Email account').fields); assert.deepStrictEqual(saved.map(f => f.kind), ['totp', 'totp']); assert.strictEqual(saved[1].value, LINK);
  const stored = await page.evaluate(async () => (await Store.items(S.vault.id, 'note')).map(r => Array.from(r.ct).map(b => String.fromCharCode(b)).join('')).join('')); assert(!stored.includes(KEY) && !stored.toLowerCase().includes('gezd gnbv'), 'setup keys are encrypted in storage');
  // codes keep ticking, and are back after locking and unlocking
  const c1 = await page.textContent('#fc-0'); await page.waitForFunction(c => document.querySelector('#fc-0').textContent !== c, c1, { timeout: 5000 });
  await page.click('#lock'); await page.waitForSelector('[data-open]'); await page.click('[data-open]'); await page.fill('#ul-pass', sug); await page.click('#ul-go'); await page.waitForSelector('#new-note', { timeout: 90000 });
  await page.click('text=Email account'); await page.click('summary:has-text("Sensitive fields")'); await page.waitForFunction(() => /^\d{3} \d{3}  \d+s$/.test((document.querySelector('#fc-0') || {}).textContent || ''));
  assert((await near()).includes((await page.textContent('#fc-0')).slice(0, 7).replace(' ', ''))); await fits();
  step('two-factor codes in a note match an independent calculation, can be set up from a QR picture, tick over, and survive lock and unlock');

  assert.deepStrictEqual(errors, [], 'console errors: ' + errors.join(' | '));
  console.log('ALL TOOLS CHECKS PASSED');
  await browser.close(); server.close();
})().catch(e => { console.error('TOOLS TEST FAIL:', (e.message || e).toString().split('\n').slice(0, 12).join('\n')); process.exit(1); });
