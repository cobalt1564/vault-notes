// Two browsers syncing a vault directly with each other, paired by exchanging codes.
// Camera scanning cannot run here, so codes are pasted; the QR image is checked by decoding it.
const { chromium } = require('/opt/npm-tools/node_modules/playwright');
const assert = require('assert');
const fs = require('fs'), path = require('path'), http = require('http');
const PASS = 'lamp river cactus violin orbit mango';

(async () => {
  const html = fs.readFileSync(path.join(__dirname, 'index.html'));
  const server = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(html); }).listen(0);
  const url = 'http://localhost:' + server.address().port + '/';
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox', '--disable-features=WebRtcHideLocalIpsWithMdns', '--allow-loopback-in-peer-connection'] });
  const errors = [];
  const device = async label => {
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
    const page = await ctx.newPage();
    page.on('pageerror', e => errors.push(label + ': ' + e)); page.on('console', m => { if (m.type() === 'error') errors.push(label + ': ' + m.text()); });
    await page.goto(url); await page.waitForSelector('#new-vault');
    return { page, label,
      toast: t => page.waitForFunction(x => document.querySelector('#toast').textContent.includes(x), t),
      saved: () => page.waitForFunction(() => document.querySelector('#ed-status')?.textContent === 'Saved and encrypted'),
      titles: () => page.$$eval('#list .item .t', els => els.map(e => e.textContent).sort()),
      open: async title => { await page.click('#list .item:has-text("' + title + '")'); await page.waitForFunction(t => document.querySelector('#rd-title')?.textContent === t, title); await page.click('#ed-mode'); },
      create: async name => { await page.click('#new-vault'); await page.fill('#cv-name', name); await page.fill('#cv-pass', PASS); await page.fill('#cv-pass2', PASS); await page.click('#cv-go');
        await page.waitForSelector('#rc-sk'); const sk = await page.textContent('#rc-sk'); await page.check('#rc-chk'); await page.click('#rc-go'); await page.waitForSelector('#new-note'); return sk; },
      note: async (title, body) => { await page.click('#new-note'); await page.fill('#ed-title', title); await page.fill('#ed-body', body); await page.waitForFunction(() => document.querySelector('#ed-status')?.textContent === 'Saved and encrypted'); } };
  };
  // shows a code on `from`, reads it on `to`, carries the reply back
  const pair = async (from, to, openTo) => {
    await from.page.click('#settings'); await from.page.click('#set-peer'); await from.page.click('#pair-show'); await from.page.waitForSelector('#pair-code');
    const code = await from.page.inputValue('#pair-code');
    await openTo(); await to.page.click('#pair-read'); await to.page.fill('#pair-in', code); await to.page.click('#pair-use');
    await to.page.waitForSelector('#pair-wait'); const reply = await to.page.inputValue('#pair-code');
    await from.page.fill('#pair-in', reply); await from.page.click('#pair-use');
    return { code, reply };
  };
  const fromSettings = d => async () => { await d.page.click('#settings'); await d.page.click('#set-peer'); };
  const words = [];
  const done = async d => { await d.page.waitForSelector('#peer-result', { timeout: 60000 }); const t = await d.page.textContent('#peer-result'); const w = await d.page.textContent('#peer-check-words'); assert.strictEqual(w.split(' ').length, 4); words.push(w); await d.page.click('#peer-done'); return t; };
  const step = s => console.log('ok  ', s);
  const A = await device('A'), B = await device('B'), C = await device('C');

  const sk = await A.create('Shared');
  await A.note('Boiler ZEBRAQUARTZ', 'SECRETLINE one');
  const big = Buffer.alloc(900 * 1024); for (let i = 0; i < big.length; i++) big[i] = (i * 7 + 3) & 255;
  await A.page.setInputFiles('#att-file', [{ name: 'scan.bin', mimeType: 'application/octet-stream', buffer: big }]);
  await A.page.waitForFunction(() => document.querySelectorAll('#ed-atts .arow').length === 1); await A.saved();
  await A.note('Passport', 'renew by June');

  // 1. a device with nothing on it receives the vault
  const codes = await pair(A, B, async () => { await B.page.click('#add-peer'); });
  assert(/^VN1[A-Za-z0-9_-]+$/.test(codes.code) && /^VN1/.test(codes.reply));
  console.log('     pairing code lengths:', codes.code.length, codes.reply.length);
  await B.page.waitForSelector('#ul-sk'); assert((await B.page.textContent('h1')).includes('Shared'));
  await B.page.fill('#ul-sk', sk); await B.page.fill('#ul-pass', PASS); await B.page.click('#ul-go');
  const rb = await done(B), ra = await done(A);
  assert(/^3 item\(s\) received and 0 sent/.test(rb), rb); assert(/^0 item\(s\) received and 3 sent/.test(ra), ra);
  assert.deepStrictEqual(await B.titles(), ['Boiler ZEBRAQUARTZ', 'Passport']);
  await B.open('Boiler ZEBRAQUARTZ');
  const same = await B.page.evaluate(async () => { const a = E.note.atts[0]; const bytes = await VN.openItem(S.session, await Store.get(a.id)); let ok = bytes.length === 900 * 1024; for (let i = 0; ok && i < bytes.length; i += 997) ok = bytes[i] === ((i * 7 + 3) & 255); return ok; });
  assert(same, '900 KB attachment arrived intact');
  step('a new device receives the whole vault over a direct connection, after entering the Secret Key and passphrase');

  // the QR picture really contains the pairing code
  await A.page.click('#settings'); await A.page.click('#set-peer'); await A.page.click('#pair-show'); await A.page.waitForSelector('#pair-qr');
  const qr = await A.page.evaluate(() => { const c = document.querySelector('#pair-qr'); const d = decodeQR(c.getContext('2d').getImageData(0, 0, c.width, c.height)); return { ok: d === document.querySelector('#pair-code').value, px: c.width }; });
  assert(qr.ok, 'QR decodes back to the code'); console.log('     QR image:', qr.px + 'px');
  // wrong kinds of code are explained, not just refused
  await A.page.fill('#pair-in', 'hello there'); await A.page.click('#pair-use'); await A.toast('not a Vault Notes pairing code');
  await A.page.fill('#pair-in', await A.page.inputValue('#pair-code')); await A.page.click('#pair-use'); await A.toast('That is the first code again');
  await A.page.click('#pair-cancel');
  step('the QR image decodes to the pairing code; wrong or misplaced codes get a clear message');

  // 2. both sides change things, including the same note; one more pairing brings them into step
  await A.note('Only on A', 'a'); await B.note('Only on B', 'b');
  await A.open('Passport'); await A.page.fill('#ed-body', 'A wrote this first'); await A.saved();
  await new Promise(r => setTimeout(r, 40));
  await B.open('Passport'); await B.page.fill('#ed-body', 'B wrote this second'); await B.saved();
  await pair(A, B, fromSettings(B));
  const r2b = await done(B), r2a = await done(A);
  assert(/changed on both devices/.test(r2a) && /changed on both devices/.test(r2b), r2a + ' | ' + r2b);
  for (const d of [A, B]) {
    assert.deepStrictEqual(await d.titles(), ['Boiler ZEBRAQUARTZ', 'Only on A', 'Only on B', 'Passport']);
    await d.open('Passport'); assert.strictEqual(await d.page.inputValue('#ed-body'), 'B wrote this second');
    await d.page.click('#ed-history'); await d.page.waitForSelector('#hist-restore');
    assert.strictEqual(await d.page.locator('.vlist button:has-text("Changed on another device")').count(), 1);
    await d.page.click('.vlist button:has-text("Changed on another device")'); assert((await d.page.textContent('.modal pre')).includes('A wrote this first'));
    await d.page.click('.modal >> text=Close');
  }
  step('changes on both devices merge in one pairing; a note changed on both keeps the later text and files the earlier one in History');

  // 3. a permanent delete travels, and a second sync finds nothing left to do
  await A.open('Only on A'); await A.page.click('#ed-trash'); await A.page.click('#nav >> text=Trash'); await A.page.click('#list .item'); await A.page.click('#ed-purge'); await A.page.click('.modal .btn.danger');
  await A.page.waitForSelector('#list .empty'); await A.page.click('#nav >> text=All notes');
  await pair(B, A, fromSettings(A)); await done(A); await done(B);
  assert.deepStrictEqual(await B.titles(), ['Boiler ZEBRAQUARTZ', 'Only on B', 'Passport']);
  await pair(A, B, fromSettings(B));
  assert(/^0 item\(s\) received and 0 sent\.$/.test(await done(B))); assert(/^0 item\(s\) received and 0 sent\.$/.test(await done(A)));
  const view = d => d.page.evaluate(async () => JSON.stringify((await Store.manifest(S.vault.id)).map(m => m.id + m.mt + m.dv + m.type).sort()));
  assert.strictEqual(await view(A), await view(B), 'both devices hold exactly the same items');
  step('a permanent delete carries across; afterwards both devices hold identical data and a repeat sync moves nothing');

  // 4. a device with a different vault open is turned away
  await C.create('Unrelated'); await C.note('Private to C', 'x');
  await pair(A, C, fromSettings(C));
  await A.toast('different vault open'); await C.toast('different vault open');
  assert.deepStrictEqual(await C.titles(), ['Private to C']); assert.deepStrictEqual(await A.titles(), ['Boiler ZEBRAQUARTZ', 'Only on B', 'Passport']);
  step('pairing with a device that has a different vault open exchanges nothing');

  // 5. a locked copy on the first screen can be brought up to date (existing vault, passphrase only)
  await A.note('Written while B was locked', 'z');
  await B.page.click('#lock'); await B.page.waitForSelector('#add-peer');
  await pair(A, B, async () => { await B.page.click('#add-peer'); });
  await B.page.waitForSelector('#ul-pass'); assert.strictEqual(await B.page.locator('#ul-sk').count(), 0, 'Secret Key already on this device');
  await B.page.fill('#ul-pass', PASS); await B.page.click('#ul-go'); await done(B); await done(A);
  assert((await B.titles()).includes('Written while B was locked'));
  step('a locked vault can be updated from the first screen with just its passphrase');

  assert.deepStrictEqual(errors, [], 'console errors: ' + errors.join(' | '));
  // every finished sync showed four safety words, the same on both ends of a connection and different for each connection
  assert(words.length >= 4); const tally = {}; for (const w of words) tally[w] = (tally[w] || 0) + 1; assert(Object.values(tally).every(n => n === 2), 'each set of words appears on exactly the two paired devices: ' + JSON.stringify(tally));
  console.log('ALL DEVICE-TO-DEVICE CHECKS PASSED');
  await browser.close(); server.close();
})().catch(e => { console.error('PEER TEST FAIL:', (e.message || e).toString().split('\n').slice(0, 14).join('\n')); process.exit(1); });
