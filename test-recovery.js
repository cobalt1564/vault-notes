// The recovery code in a real browser: making it, getting back in with it, a new device with only a backup and the code, splitting, turning it off.
const { chromium } = require('/opt/npm-tools/node_modules/playwright');
const fs = require('fs'), http = require('http'), assert = require('assert');
(async () => {
  const html = fs.readFileSync(__dirname + '/index.html'), server = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(html); }).listen(0), url = 'http://localhost:' + server.address().port + '/';
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] }), errors = [], step = s => console.log('ok  ', s), PASS = 'lamp river cactus violin orbit mango', NEW = 'copper lantern meadow piano twelve';
  const open = async () => { const c = await browser.newContext({ viewport: { width: 390, height: 844 }, acceptDownloads: true }); await c.route('https://**', r => r.abort()); const p = await c.newPage(); p.setDefaultTimeout(20000); p.on('pageerror', e => errors.push(String(e))); await p.goto(url); await p.waitForSelector('#new-vault'); return p; };
  const toast = (p, re) => p.waitForFunction(s => new RegExp(s).test(document.querySelector('#toast').textContent), re.source);
  const A = await open(); await A.click('#new-vault'); await A.fill('#cv-name', 'Legacy'); await A.fill('#cv-pass', PASS); await A.fill('#cv-pass2', PASS); await A.click('#cv-go'); await A.waitForSelector('#rc-sk'); const sk = await A.textContent('#rc-sk'); await A.check('#rc-chk'); await A.click('#rc-go');
  await A.click('#new-note'); await A.fill('#ed-title', 'For the kids'); await A.waitForFunction(() => document.querySelector('#ed-status')?.textContent === 'Saved and encrypted');
  const confirmed = async p => { const c = await p.$('.modal input[type=checkbox]'); if (c) await c.check(); await p.click('.modal button.danger, .modal button.primary'); };
  const make = async p => { await p.click('#settings'); await p.click('#set-rec'); await confirmed(p); await p.fill('.modal input[type=password]', p.pass || PASS); await p.click('.modal button.primary'); await p.waitForSelector('#rec-val'); return p.textContent('#rec-val'); };
  await A.click('#lock'); await A.click('[data-open]'); assert.strictEqual(await A.locator('#ul-rec').count(), 0, 'no mention of a code where there is none'); await A.fill('#ul-pass', PASS); await A.click('#ul-go');
  await A.waitForSelector('#settings'); const code = await make(A);
  const [dl] = await Promise.all([A.waitForEvent('download'), A.click('#rec-save')]); assert(fs.readFileSync(await dl.path(), 'utf8').includes(code)); assert(await A.isDisabled('#rec-done')); await A.check('#rec-ok'); await A.click('#rec-done');
  assert(!(await A.evaluate(async () => JSON.stringify(await Store.vaults()) + JSON.stringify(localStorage))).includes(code.slice(3, 20)), 'the code itself is not stored'); step('a recovery code is made, saved as a sheet, and not kept');
  await A.click('#settings'); assert((await A.textContent('#rec-state')).includes('on, made')); const [pk] = await Promise.all([A.waitForEvent('download'), A.click('#set-export')]); const pkg = await pk.path();

  // forgotten passphrase
  await A.click('#lock'); await A.click('[data-open]'); await A.click('#ul-rec'); await A.fill('#rec-in', code.replace(/.$/, c => (c === 'A' ? 'B' : 'A'))); await A.click('#rec-go'); await toast(A, /typing mistake/);
  await A.fill('#rec-in', code.toLowerCase()); await A.click('#rec-go'); await A.fill('#rp-1', NEW); await A.fill('#rp-2', NEW); await A.click('#rp-go'); await A.waitForSelector('#rec-in-done'); assert.strictEqual(await A.locator('#rec-newsk').count(), 0); await A.click('#rec-in-done'); await A.waitForSelector('#list .item:has-text("For the kids")');
  await A.click('#lock'); await A.click('[data-open]'); await A.fill('#ul-pass', PASS); await A.click('#ul-go'); await toast(A, /do not open/); await A.fill('#ul-pass', NEW); await A.click('#ul-go'); await A.waitForSelector('#list .item'); step('the code opens the vault, a new passphrase replaces the old');

  // only a backup file and the code
  const B = await open(); await B.setInputFiles('#import-file', pkg); await B.waitForSelector('[data-open]'); await B.click('[data-open]'); await B.waitForSelector('#ul-sk'); await B.click('#ul-rec');
  await B.fill('#rec-in', 'Vault Notes vault "Legacy"\nRecovery code: ' + code); await B.click('#rec-go'); await B.fill('#rp-1', NEW); await B.fill('#rp-2', NEW); await B.click('#rp-go'); await B.waitForSelector('#rec-newsk'); const nsk = await B.textContent('#rec-newsk'); assert.notStrictEqual(nsk, sk); await B.click('#rec-in-done'); await B.waitForSelector('#list .item:has-text("For the kids")');
  await B.reload(); await B.click('[data-open]'); await B.fill('#ul-pass', NEW); await B.click('#ul-go'); await B.waitForSelector('#list .item'); step('a backup and the code are enough on a new device, which gets a new Secret Key');

  // split it, and put it back together
  A.pass = NEW; const code2 = await make(A); assert.notStrictEqual(code2, code); await A.click('#rec-split'); await A.waitForFunction(() => T.tool === 'split' && T.ks.secret.includes('Recovery code: R1-'));
  const back = await A.evaluate(async () => { const p = await Tools.splitSecret(T.ks.secret, 3, 2), r = await Tools.joinShares([p[0], p[2]].join('\n')); return typeof r === 'string' ? r : r.secret || r.text; });
  assert(back.includes(code2)); await A.evaluate(() => lock()); assert.strictEqual(await A.evaluate(() => T.ks.secret || ''), '', 'locking clears it from the splitter'); await A.click('#tab-notes').catch(() => {}); await A.click('[data-open]');
  await A.click('#ul-rec'); await A.fill('#rec-in', code); await A.click('#rec-go'); await toast(A, /not the recovery code/); await A.fill('#rec-in', back); await A.click('#rec-go'); await A.waitForSelector('#rp-1'); step('replacing it stops the old code; a split code opens the vault once rejoined');
  await A.click('.modal button:has-text("Cancel")'); assert.strictEqual(await A.evaluate(() => S.session), null); await A.fill('#ul-pass', NEW); await A.click('#ul-go'); await A.waitForSelector('#settings');
  await A.click('#settings'); await A.click('#set-recoff'); await A.click('.modal button.danger, .modal button.primary'); await A.waitForFunction(() => /Recovery code: off/.test((document.querySelector('#rec-state') || {}).textContent || '')); await A.evaluate(() => document.querySelector('#modal-root').replaceChildren()); await A.click('#lock'); await A.click('[data-open]'); assert.strictEqual(await A.locator('#ul-rec').count(), 0); step('it can be turned off');
  assert.deepStrictEqual(errors, []); console.log('ALL RECOVERY TESTS PASSED'); await browser.close(); server.close(); process.exit(0);
})().catch(e => { console.error('FAIL', e.message, e.stack.split('\n').filter(l => /test-/.test(l))[0]); process.exit(1); });
