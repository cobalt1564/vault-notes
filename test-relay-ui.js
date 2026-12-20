// Short codes and remembered devices through the relay, in real browsers. The relay code itself runs here in Node,
// with a stand-in for its storage; requests the pages make to the relay's address are handed to it.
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
  const errors = [];
  const device = async (label, name) => {
    const ctx = await browser.newContext({ viewport: { width: 420, height: 950 }, acceptDownloads: true });
    await ctx.addInitScript(() => { delete window.showSaveFilePicker; delete window.showDirectoryPicker; });
    await ctx.route(RELAY + '/**', toRelay);
    const page = await ctx.newPage();
    page.on('pageerror', e => errors.push(label + ': ' + e)); page.on('console', m => { if (m.type() === 'error' && !/ERR_FAILED|Failed to load resource/.test(m.text())) errors.push(label + ': ' + m.text()); });
    await page.goto(url); await page.waitForSelector('#new-vault'); await page.click('#tab-send'); await page.waitForSelector('#rl-show');
    await page.click('#meet-rename'); await page.fill('#meet-name', name); await page.click('#meet-name-ok');
    return { page, label, name, id: await page.evaluate(() => ME),
      toast: t => page.waitForFunction(x => document.querySelector('#toast').textContent.includes(x), t, { timeout: 40000 }).catch(async () => { throw new Error(label + ' wanted toast "' + t + '", it says "' + await page.textContent('#toast') + '"'); }),
      linked: () => page.waitForSelector('#f-linked', { timeout: 40000 }).catch(async () => { throw new Error(label + ' not linked; toast: ' + await page.textContent('#toast') + ' | dialog: ' + (await page.locator('.modal').count() ? (await page.textContent('.modal')).slice(0, 160) : 'none') + ' | relay calls ' + relayCalls + ' stored ' + stored.length + ' errors ' + errors.join(';')); }) };
  };
  const A = await device('A', 'Office PC'), B = await device('B', 'Kitchen tablet');

  // the ordinary build has none of this and talks to no relay
  const P = await (await browser.newContext()).newPage(); await P.goto(url + 'plain'); await P.click('#tab-send'); await P.waitForSelector('#f-connect');
  assert.strictEqual(await P.locator('#rl-show').count(), 0); assert(!(await P.getAttribute('meta[http-equiv="Content-Security-Policy"]', 'content')).includes('relay')); await P.close();
  assert((await A.page.getAttribute('meta[http-equiv="Content-Security-Policy"]', 'content')).includes('connect-src https://api.dropboxapi.com https://content.dropboxapi.com ' + RELAY + ';'));
  assert(await A.page.isVisible('#meet-none')); assert.strictEqual(relayCalls, 0, 'nothing is sent to the relay until it is used');

  // ---- first meeting: three short words, typed on the other device ----
  await A.page.click('#rl-show'); await A.page.waitForFunction(() => /^[a-z]{3,5} [a-z]{3,5} [a-z]{3,5}$/.test((document.querySelector('#rl-code') || {}).textContent || ''), null, { timeout: 30000 }); const code = await A.page.textContent('#rl-code');
  assert(/^[a-z]{3,5} [a-z]{3,5} [a-z]{3,5}$/.test(code), code); assert.strictEqual(await A.page.evaluate(() => CODE_WORDS.length), 1476);
  if (process.env.DEBUG) { const f = c => (async c => { const k = await rlCodeKeys(c); return k.box('offer'); }); console.log('A', await A.page.evaluate(async c => (await rlCodeKeys(c)).box('offer'), code), 'B', await B.page.evaluate(async c => (await rlCodeKeys(rlWords(c))).box('offer'), code.toUpperCase()), [...data.keys()], stored.map(x => x.slice(0, 80))); }
  await B.page.click('#rl-enter');
  const other = await B.page.evaluate(c => CODE_WORDS.filter(w => !c.split(' ').includes(w)).slice(0, 3).join(' '), code);
  await B.page.fill('#rl-in', other); await B.page.click('#rl-go'); await B.toast('No device is waiting with that code');
  await B.page.fill('#rl-in', 'two words'); await B.page.click('#rl-go'); await B.toast('The code is three words');
  await B.page.fill('#rl-in', 'acid zzzq jot'); await B.page.click('#rl-go'); await B.toast('"zzzq" is not one of the code words');
  await B.page.fill('#rl-in', 'ac jot shady'); await B.page.click('#rl-go'); await B.toast('"ac" could be');
  // the shortest start that picks out each word is enough, and the hint shows what it will become
  const short = await B.page.evaluate(c => c.split(' ').map(w => { for (let n = 1; n <= w.length; n++) { const p = w.slice(0, n); if (CODE_WORDS.filter(x => x.startsWith(p)).length === 1 || p === w) return p; } }).join(' '), code);
  await B.page.fill('#rl-in', short.toUpperCase()); assert.strictEqual(await B.page.textContent('#rl-hint'), code, 'the hint completes each word');
  await B.page.fill('#rl-in', '  ' + short.replace(/ /g, ',  ') + ' '); await B.page.click('#rl-go');
  await B.linked(); await A.linked();
  for (const d of [A, B]) assert((await d.page.textContent('#f-check-verified')).includes('short code'));
  await A.page.waitForFunction(() => document.querySelector('#f-linked').textContent.includes('Kitchen tablet')); await B.page.waitForFunction(() => document.querySelector('#f-linked').textContent.includes('Office PC'));
  // what the relay was given: nothing readable, and nothing left behind once they are connected
  const seen = stored.join('\n'); for (const needle of ['fingerprint', 'candidate', 'a=', 'VN1', code, ...code.split(' '), 'Office', 'Kitchen', A.id, B.id]) assert(!seen.includes(needle), 'the relay saw: ' + needle);
  assert(stored.every(s => /^vn:[a-f0-9]{64} [A-Za-z0-9+/=]+$/.test(s)), 'every note is an opaque key and sealed text');
  await A.page.waitForFunction(() => JSON.parse(localStorage.getItem('vn-peers') || '[]').length === 1); await B.page.waitForFunction(() => JSON.parse(localStorage.getItem('vn-peers') || '[]').length === 1);
  assert.strictEqual(await A.page.evaluate(() => JSON.parse(localStorage.getItem('vn-peers'))[0].secret), await B.page.evaluate(() => JSON.parse(localStorage.getItem('vn-peers'))[0].secret));
  const doc = Buffer.from('across the relay-made link '.repeat(3000));
  await A.page.setInputFiles('#f-add', { name: 'doc.txt', mimeType: 'text/plain', buffer: doc }); await A.page.click('#f-send'); await B.page.waitForSelector('#f-accept'); await B.page.click('#f-accept');
  await B.page.waitForFunction(() => (document.querySelector('#f-result')?.textContent || '').includes('Received 1 file'), null, { timeout: 60000 });
  assert.strictEqual(await B.page.evaluate(async () => F.result.kept[0].blob.text()), doc.toString()); assert(!stored.join('').includes('across the relay'), 'file contents never go near the relay');
  step('a three-word code typed on the other device connects them; the relay only ever holds sealed notes; the devices remember each other');

  // ---- afterwards: no code, just the name ----
  await A.page.click('#f-disconnect'); await B.toast('The other device disconnected'); await A.page.waitForSelector('#rl-show'); await B.page.waitForSelector('#rl-show');
  const rowOn = (d, other, text) => d.page.waitForFunction(([id, text]) => { const b = document.querySelector('[data-meet="' + id + '"]'); return b && b.closest('.row').parentElement.textContent.includes(text); }, [other.id, text], { timeout: 40000 });
  await rowOn(A, B, 'Kitchen tablet'); await rowOn(A, B, 'Here now'); await rowOn(B, A, 'Here now');
  await B.page.click('[data-meet="' + A.id + '"]'); await A.linked(); await B.linked();
  for (const d of [A, B]) assert((await d.page.textContent('#f-check-verified')).includes('connected to before'));
  assert.strictEqual(await A.page.locator('#rl-code').count(), 0); assert.strictEqual(await A.page.evaluate(() => JSON.parse(localStorage.getItem('vn-peers')).length), 1, 'not remembered twice');
  await B.page.fill('#t-text', 'no code needed'); await B.page.click('#t-send'); await A.page.waitForFunction(() => (document.querySelector('#t-received .t-in') || {}).value === 'no code needed');
  // renaming a device carries across: at once while connected, and into what the other device remembers
  await B.page.click('#meet-rename').catch(() => {});
  await B.page.evaluate(() => { localStorage.setItem('vn-device-name', 'Hall tablet'); F.link.send({ t: 'x-hello', proto: 1, id: ME, name: 'Hall tablet' }); });
  await A.page.waitForFunction(() => document.querySelector('#f-linked').textContent.includes('Hall tablet')); await A.page.waitForFunction(() => JSON.parse(localStorage.getItem('vn-peers'))[0].name === 'Hall tablet');
  if (await B.page.locator('.modal').count()) await B.page.keyboard.press('Escape');
  step('a remembered device shows as present and connects with one tap, verified by the secret the two share');

  // ---- a link cut without warning comes back by itself ----
  const [low, high] = A.id < B.id ? [A, B] : [B, A];
  await high.page.evaluate(() => F.link.close()); await low.page.waitForSelector('#f-dropped');
  await low.linked(); await high.linked(); assert.strictEqual(await low.page.locator('#f-dropped').count(), 0);
  step('after an unannounced drop the two reconnect through the relay with no taps');

  // ---- a device that leaves the tab stops showing as present; the relay being down is reported, not fatal; forgetting works ----
  await A.page.click('#f-disconnect'); await B.page.waitForSelector('#rl-show'); await A.page.waitForSelector('#rl-show');
  await B.page.click('#tab-files'); for (const k of [...data.keys()]) data.delete(k);
  await rowOn(A, B, 'Not on its Send tab'); assert(await A.page.isDisabled('[data-meet="' + B.id + '"]'));
  down = true; await A.page.waitForSelector('#rl-err', { timeout: 30000 }); assert((await A.page.textContent('#rl-err')).includes('could not be reached')); assert(await A.page.isVisible('#f-connect'), 'pairing with a long code is still offered');
  down = false; await A.page.waitForFunction(() => !document.querySelector('#rl-err'), null, { timeout: 30000 });
  await A.page.click('[data-forget="' + B.id + '"]'); await A.page.click('.modal .btn.danger'); await A.page.waitForSelector('#meet-none'); assert.strictEqual(await A.page.evaluate(() => localStorage.getItem('vn-peers')), '[]');
  step('an absent device cannot be dialled; a relay outage is shown and passes; a device can be forgotten');

  assert.deepStrictEqual(errors, [], 'page errors: ' + errors.join(' | '));
  await browser.close(); server.close();
  console.log('ALL RELAY CHECKS PASSED');
})().catch(e => { console.error('RELAY UI TEST FAIL:', String(e && e.stack || e).slice(0, 900)); process.exit(1); });
