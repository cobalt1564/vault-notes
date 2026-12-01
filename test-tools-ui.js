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

  assert.deepStrictEqual(errors, [], 'console errors: ' + errors.join(' | '));
  console.log('ALL TOOLS CHECKS PASSED');
  await browser.close(); server.close();
})().catch(e => { console.error('TOOLS TEST FAIL:', (e.message || e).toString().split('\n').slice(0, 12).join('\n')); process.exit(1); });
