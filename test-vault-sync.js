// Vault sync between devices through short codes, and by itself between devices that remember each other.
const { chromium } = require('/opt/npm-tools/node_modules/playwright');
const assert = require('assert');
const fs = require('fs'), path = require('path'), http = require('http'), { execFileSync } = require('child_process');
const RELAY = 'https://relay.example.test';

(async () => {
  const step = s => console.log('ok  ', s);
  execFileSync('node', [path.join(__dirname, 'build.js')], { env: { ...process.env, RELAY_URL: RELAY, OUT: 'index.relay.html' } });
  execFileSync('node', [path.join(__dirname, 'build.js')], { env: { ...process.env, RELAY_URL: '', OUT: 'index.plain.html' } });
  const html = fs.readFileSync(path.join(__dirname, 'index.relay.html')), plain = fs.readFileSync(path.join(__dirname, 'index.plain.html'));
  const server = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(q.url.startsWith('/plain') ? plain : html); }).listen(0);
  const url = 'http://localhost:' + server.address().port + '/';

  // the relay, with storage held in memory
  const data = new Map(), stored = [];
  const realFetch = global.fetch;
  global.fetch = async (u, init) => {
    if (u !== 'https://store.test/pipeline') return realFetch(u, init);
    const live = k => { const e = data.get(k); if (e && e.until <= Date.now()) data.delete(k); return data.get(k); };
    return Response.json(JSON.parse(init.body).map(c => {
      if (c[0] === 'MGET') return { result: c.slice(1).map(k => (live(k) ? live(k).v : null)) };
      if (c[0] === 'SET') { data.set(c[1], { v: c[2], until: Date.now() + c[4] * 1000 }); stored.push(c[1] + ' ' + c[2]); return { result: 'OK' }; }
      if (c[0] === 'DEL') { for (const k of c.slice(1)) data.delete(k); return { result: 1 }; }
      return { error: 'unexpected' };
    }));
  };
  process.env.UPSTASH_REDIS_REST_URL = 'https://store.test'; process.env.UPSTASH_REDIS_REST_TOKEN = 'tok'; process.env.ALLOW_ORIGIN = url.slice(0, -1);
  const relay = (await import(path.join(__dirname, 'relay', 'api', 'box.js'))).default; let relayCalls = 0, down = false;
  const toRelay = async route => {
    const q = route.request(); relayCalls++;
    if (down) return route.abort();
    const res = await relay.fetch(new Request(q.url(), { method: q.method(), headers: { ...q.headers(), 'x-forwarded-for': '10.0.0.' + (relayCalls % 200) }, body: q.method() === 'POST' ? q.postData() : undefined }));
    return route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: await res.text() });
  };

  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox', '--disable-features=WebRtcHideLocalIpsWithMdns', '--allow-loopback-in-peer-connection'] });
  const PASS = 'lamp river cactus violin orbit mango', errors = [];
  const device = async (label, name, at = '') => {
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 950 } }); await ctx.route(RELAY + '/**', toRelay);
    await ctx.addInitScript(n => localStorage.setItem('vn-device-name', n), name);
    const page = await ctx.newPage();
    page.on('pageerror', e => errors.push(label + ': ' + e)); page.on('console', m => { if (m.type() === 'error' && !/ERR_FAILED|Failed to load resource/.test(m.text())) errors.push(label + ': ' + m.text()); });
    await page.goto(url + at); await page.waitForSelector('#new-vault');
    const d = { page, label, name, id: await page.evaluate(() => ME),
      until: async (fn, arg, what) => page.waitForFunction(fn, arg, { timeout: 60000 }).catch(async () => { throw new Error(label + ': ' + what + ' | toast: ' + await page.textContent('#toast') + ' | ' + JSON.stringify(await page.evaluate(() => ({ err: Vs.err, active: Vs.active, tried: [...Vs.tried], view: S.view, rows: Vs.rows.map(r => [r.mark, r.same]) })))); }),
      has: t => d.until(x => [...document.querySelectorAll('#list .item .t')].some(e => e.textContent === x), t, 'never got "' + t + '"'),
      hasNot: t => d.until(x => ![...document.querySelectorAll('#list .item .t')].some(e => e.textContent === x), t, 'still has "' + t + '"'),
      inStep: () => d.until(() => !Vs.active && Vs.rows.some(r => r.same), null, 'not in step'),
      note: async (t, b) => { await page.click('#new-note'); await page.fill('#ed-title', t); await page.fill('#ed-body', b); await page.waitForFunction(() => document.querySelector('#ed-status')?.textContent === 'Saved and encrypted'); },
      create: async n => { await page.click('#new-vault'); await page.fill('#cv-name', n); await page.fill('#cv-pass', PASS); await page.fill('#cv-pass2', PASS); await page.click('#cv-go'); await page.waitForSelector('#rc-sk'); const sk = await page.textContent('#rc-sk'); await page.check('#rc-chk'); await page.click('#rc-go'); await page.waitForSelector('#new-note'); return sk; } };
    return d;
  };
  const short = async (from, openTo, to) => {
    await from.page.click('#settings'); await from.page.click('#set-peer'); await from.page.click('#pair-short-show');
    await from.page.waitForFunction(() => /^[a-z]+ [a-z]+ [a-z]+$/.test((document.querySelector('#rl-code') || {}).textContent || ''), null, { timeout: 30000 }); const code = await from.page.textContent('#rl-code');
    await openTo(); await to.page.click('#pair-short-enter'); await to.page.fill('#rl-in', code); await to.page.click('#rl-go'); return code;
  };
  const A = await device('A', 'Office PC'), B = await device('B', 'Kitchen tablet'), C = await device('C', 'Other phone');
  const sk = await A.create('Shared'); await A.note('Boiler', 'SECRETLINE one'); assert.strictEqual(relayCalls, 0, 'nothing goes to the relay before two devices have met');

  // without a relay only the long form is there
  const P = await device('P', 'Plain', 'plain'); await P.create('Plain'); await P.page.click('#settings'); assert.strictEqual(await P.page.locator('#set-peerauto').count(), 0); assert(!(await P.page.isVisible('#vs-list')));
  await P.page.click('#set-peer'); await P.page.waitForSelector('#pair-show'); assert.strictEqual(await P.page.locator('#pair-short-show').count(), 0); await P.page.close(); step('without a relay, vault sync offers only the long code');

  // a new device gets the whole vault with three words
  await short(A, () => B.page.click('#add-peer'), B);
  await B.page.waitForSelector('#ul-sk', { timeout: 60000 }); await B.page.fill('#ul-sk', sk); await B.page.fill('#ul-pass', PASS); await B.page.click('#ul-go');
  for (const [d, other] of [[A, B], [B, A]]) { await d.page.waitForSelector('#peer-remembered', { timeout: 60000 }); assert((await d.page.textContent('#peer-remembered')).includes(other.name)); await d.page.click('#peer-done'); }
  await B.has('Boiler'); const secret = d => d.page.evaluate(() => Vs.peers.map(p => p.secret).join());
  assert.strictEqual(await secret(A), await secret(B)); assert.strictEqual(Buffer.from(await secret(A), 'base64').length, 32); step('three words bring a new device the vault, and both remember each other');
  // kept inside the vault: nothing about the other device is readable in the browser's storage
  const readable = d => d.page.evaluate(async () => { await new Promise(r => setTimeout(r, 300)); return JSON.stringify(localStorage) + JSON.stringify(await Store.vaults(), (k, v) => (ArrayBuffer.isView(v) ? new TextDecoder('latin1').decode(v) : v)); });
  for (const [d, o] of [[A, B], [B, A]]) { const t = await readable(d); for (const x of [o.name, await secret(d)]) assert(!t.includes(x), d.label + ' stores readable: ' + x); }
  step('the remembered device is stored only in encrypted form');

  // from here on nothing is pressed
  await A.inStep(); await B.inStep();
  let t0 = Date.now(); await A.note('From the office', 'a'); await B.has('From the office'); const there = Date.now() - t0; t0 = Date.now(); await B.note('From the kitchen', 'b'); await A.has('From the kitchen'); console.log('     seconds to arrive:', there / 1000, (Date.now() - t0) / 1000); await A.inStep(); await B.inStep(); step('a note made on either device reaches the other by itself');
  const quiet = await A.page.evaluate(() => Vs.last); await sleep(25000); assert.strictEqual(await A.page.evaluate(() => Vs.last), quiet, 'no needless syncs once in step'); step('nothing more happens while both are the same');

  // changed on both while apart, then both unlock
  const lockIt = d => d.page.evaluate(() => lock()), unlock = async d => { await d.page.click('[data-open]'); await d.page.fill('#ul-pass', PASS); await d.page.click('#ul-go'); await d.page.waitForSelector('#new-note'); };
  await lockIt(B); const edit = async (d, body) => { await d.page.click('#list .item:has-text("Boiler")'); await d.page.click('#ed-mode'); await d.page.fill('#ed-body', body); await sleep(200); await d.page.waitForFunction(() => document.querySelector('#ed-status')?.textContent === 'Saved and encrypted'); };
  await edit(A, 'office version'); await lockIt(A); await unlock(B); await edit(B, 'kitchen version'); await sleep(500); await unlock(A);
  const body = d => d.page.evaluate(() => { const n = [...S.notes.values()].map(x => x.note || x).find(x => x.title === 'Boiler'); return n && n.body; });
  await A.until(() => !Vs.active && Vs.last && Vs.rows.some(r => r.same), null, 'no sync after both unlocked'); await B.inStep();
  assert.strictEqual(await body(A), 'kitchen version'); assert.strictEqual(await body(B), 'kitchen version');
  const hist = await A.page.evaluate(async () => (await Store.manifest(S.vault.id)).filter(m => m.type !== 'note').length); assert(hist > 0, 'the other version is kept'); step('a note changed on both ends the same on both, with the other version kept');

  // the second time in line: Sync now, and the switch
  await B.page.click('#settings'); await B.page.waitForSelector('#vs-list [data-vs] button:not([disabled])', { timeout: 30000 }); assert((await B.page.textContent('#vs-list')).includes('In step'));
  if (process.env.SHOT) await B.page.screenshot({ path: 'shots/vs-settings.png', fullPage: true });
  await B.page.click('#vs-list [data-vs] button'); await B.until(() => /Synced with Office PC: 0 in, 0 out/.test(document.querySelector('#toast').textContent), null, 'Sync now did nothing'); step('Sync now works with one tap');
  await B.page.click('#set-peerauto'); await B.page.waitForSelector('#vs-off'); await sleep(1000); await A.until(() => Vs.rows.length && !Vs.rows.some(r => r.mark), null, 'still sees a device that switched it off');
  await B.page.click('#set-peerauto'); await B.page.waitForSelector('[data-vs]'); await B.inStep(); step('it can be switched off and on for a vault');
  // this device's name can be changed from here, and the other device shows the new one
  await B.page.click('#vs-rename'); await B.page.fill('#meet-name', 'Hall tablet'); await B.page.click('#meet-name-ok'); await B.page.waitForFunction(() => /Hall tablet/.test((document.querySelector('#vs-me') || {}).textContent || '')); B.name = 'Hall tablet';
  await A.until(() => allPeers().some(p => p.name === 'Hall tablet'), null, 'the new name did not reach the other device'); await A.inStep(); await B.inStep(); step('a device can be renamed from the vault settings, and the others pick it up');
  await B.page.keyboard.press('Escape');

  // a clock two days fast: noticed through the relay, said in Settings, and the edit is stamped with the real time
  await B.page.evaluate(() => { const r = Date.now; Date.now = () => r() + 2 * 864e5; Vs.at = Vs.putAt = Vs.quietUntil = 0; }); await B.page.evaluate(() => vsTick()); await B.until(() => Sync.skew() === 2880, null, 'did not notice its clock');
  await B.page.evaluate(() => document.querySelector('#modal-root').replaceChildren()); await B.note('Made with a fast clock', 'x'); await A.has('Made with a fast clock'); assert.strictEqual(await A.page.evaluate(async () => (await Store.manifest(S.vault.id)).filter(m => m.mt > Date.now() + 6e4).length), 0);
  await B.page.click('#settings'); assert(/about 2 days fast/.test(await B.page.textContent('#clock-note'))); await B.page.reload(); B.name = 'Kitchen tablet';      /* the test sets the name afresh on every load */ await B.page.waitForSelector('[data-open]'); await unlock(B); await B.inStep(); step('a wrong clock is noticed and corrected');

  // a device with a different vault open is turned away, and is not remembered
  await C.create('Different');
  await short(A, async () => { await C.page.click('#settings'); await C.page.click('#set-peer'); }, C);
  await C.until(() => /different vault open/.test(document.querySelector('#toast').textContent), null, 'accepted a different vault'); assert.strictEqual(await C.page.evaluate(() => allPeers().length), 0); step('a device with a different vault is turned away');
  // someone without the vault's key claims to have it
  await A.page.keyboard.press('Escape'); await sleep(500);
  await A.page.evaluate(() => { for (const b of document.querySelectorAll('.modal button')) if (/Done|Close|Cancel/.test(b.textContent)) b.click(); });
  const vid = await A.page.evaluate(() => S.vault.id);
  await short(A, async () => { await C.page.evaluate(() => { document.querySelector('#modal-root').replaceChildren(); }); await C.page.evaluate(v => { S.vault = { ...S.vault, id: v }; }, vid); await C.page.click('#settings'); await C.page.click('#set-peer'); }, C);
  await A.until(() => /could not prove it holds this vault/.test(document.querySelector('#toast').textContent), null, 'an imposter was not caught'); assert.strictEqual(await A.page.evaluate(() => allPeers().length), 1); step('a device that only claims to have the vault is caught');

  // the Send tab lists the vault's devices, only while it is unlocked
  await A.page.evaluate(() => { document.querySelector('#modal-root').replaceChildren(); }); await B.page.evaluate(() => { document.querySelector('#modal-root').replaceChildren(); });
  const sendTab = async d => { if (await d.page.isVisible('#to-files')) await d.page.click('#to-files'); await d.page.click('#tab-send'); await d.page.waitForSelector('#meet'); };
  await sendTab(A); await sendTab(B);
  assert((await A.page.textContent('#meet-vault')).includes('From your vault: Shared')); assert.strictEqual(await A.page.locator('#meet-none').count(), 0);
  const ready = '#meet-vault [data-meet]:not([disabled])'; await A.page.waitForSelector(ready, { timeout: 40000 }); if (process.env.SHOT) await A.page.screenshot({ path: 'shots/vs-send.png' });
  await A.page.click(ready); await A.page.waitForSelector('#f-linked', { timeout: 40000 }); await B.page.waitForSelector('#f-linked', { timeout: 40000 }); await sleep(1500);
  for (const d of [A, B]) assert.strictEqual(await d.page.evaluate(() => Rl.peers.length), 0, 'connecting this way does not move it to the always-listed devices'); step('a vault device can be used in Send with one tap');
  await lockIt(A); await A.page.waitForSelector('#f-linked'); await B.page.waitForSelector('#t-text'); await B.page.fill('#t-text', 'after locking'); await B.page.click('#t-send'); await A.page.waitForSelector('#t-received', { timeout: 20000 }); assert.strictEqual(await A.page.inputValue('#t-received textarea'), 'after locking'); step('locking leaves an open connection to finish');
  await A.page.evaluate(() => disconnectFiles()); await A.page.waitForSelector('#meet'); await B.page.waitForSelector('#meet');
  assert.strictEqual(await A.page.locator('#meet-vault').count(), 0); const where = await A.page.evaluate(n => [...document.querySelectorAll('body *')].filter(e => !/SCRIPT|STYLE/.test(e.tagName) && [...e.childNodes].some(c => c.nodeType === 3 && c.data.includes(n))).map(e => (e.id || e.className) + ': ' + e.textContent), B.name); assert.deepStrictEqual(where, [], 'the name is gone'); assert(!(await readable(A)).includes(B.name)); assert.deepStrictEqual(await A.page.evaluate(() => [allPeers().length, Object.keys(Rl.online).length, Vs.here.length]), [0, 0, 0]);
  await B.until(() => !document.querySelector('#meet-vault [data-meet]:not([disabled])'), null, 'still offers a locked device'); step('locking removes the vault devices from Send, on both sides');
  // met in Send as well: from then on it is always listed
  const words = async d => { await d.page.click('#rl-show'); await d.page.waitForFunction(() => /^[a-z]+ [a-z]+ [a-z]+$/.test((document.querySelector('#rl-code') || {}).textContent || ''), null, { timeout: 30000 }); return d.page.textContent('#rl-code'); };
  const w = await words(A); await B.page.click('#rl-enter'); await B.page.fill('#rl-in', w); await B.page.click('#rl-go');
  for (const d of [A, B]) await d.until(() => Rl.peers.length === 1, null, 'not remembered through Send'); assert.strictEqual(await B.page.evaluate(() => Vs.peers.length), 0); await A.page.evaluate(() => disconnectFiles()); await A.page.waitForSelector('#meet-list'); assert((await A.page.textContent('#meet-list')).includes(B.name));
  assert.strictEqual(await A.page.evaluate(() => !!S.session), false); step('a device also met in Send is listed whether or not the vault is unlocked');
  await A.page.click('#tab-notes'); await unlock(A); await A.inStep(); assert.strictEqual(await A.page.evaluate(() => allPeers().length), 1); step('and it still syncs the vault by itself');

  // the relay never saw anything readable
  const all = stored.join('\n'); for (const t of ['SECRETLINE', 'Boiler', 'Shared', 'Office PC', vid, A.id, B.id]) assert(!all.includes(t), 'the relay saw ' + t); step('the relay saw nothing readable');
  await lockIt(A); await sleep(1500); await B.until(() => Vs.rows.length && !Vs.rows.some(r => r.mark), null, 'a locked device still shows as open'); step('locking takes the notice down at once');
  assert.deepStrictEqual(errors, []); console.log('ALL VAULT SYNC TESTS PASSED'); await browser.close(); server.close(); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
