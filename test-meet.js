// Devices that share a Dropbox folder find each other and connect with no pairing code.
// Dropbox is simulated, following its documented HTTP behaviour; it is not the real service.
const { chromium } = require('/opt/npm-tools/node_modules/playwright');
const assert = require('assert');
const fs = require('fs'), path = require('path'), http = require('http');
const PASS = 'lamp river cactus violin orbit mango';
function fakeDropbox() {
  const files = new Map(); let n = 0; const log = [];
  const json = (route, status, obj) => route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(obj) });
  const notFound = route => json(route, 409, { error_summary: 'path/not_found/..', error: { '.tag': 'path', path: { '.tag': 'not_found' } } });
  const handler = async route => {
    const req = route.request(), url = new URL(req.url()), p = url.pathname;
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST' } });
    log.push(p);
    if (p === '/oauth2/token') {
      const f = new URLSearchParams(req.postData() || '');
      if (f.get('client_id') !== 'testappkey123' || f.get('client_secret')) return json(route, 400, { error: 'invalid_client' });
      if (f.get('grant_type') === 'authorization_code') {
        if (f.get('code') !== 'GOODCODE' || !(f.get('code_verifier') || '').length || f.get('redirect_uri')) return json(route, 400, { error: 'invalid_grant', error_description: 'code has expired' });
        return json(route, 200, { access_token: 'at-first', refresh_token: 'rt-1', expires_in: 14400, token_type: 'bearer' });
      }
      if (f.get('grant_type') === 'refresh_token' && f.get('refresh_token') === 'rt-1') return json(route, 200, { access_token: 'at-refreshed', expires_in: 14400, token_type: 'bearer' });
      return json(route, 400, { error: 'invalid_grant' });
    }
    const auth = req.headers()['authorization'];
    if (auth !== 'Bearer at-first' && auth !== 'Bearer at-refreshed') return json(route, 401, { error_summary: 'invalid_access_token/' });
    const body = () => JSON.parse(req.postData() || '{}'), arg = () => JSON.parse(req.headers()['dropbox-api-arg']);
    if (p === '/2/files/get_metadata') { const f = files.get(body().path); return f ? json(route, 200, { '.tag': 'file', rev: f.rev }) : notFound(route); }
    if (p === '/2/files/download') {
      const a = arg().path, f = a.startsWith('rev:') ? [...files.values()].find(x => x.rev === a.slice(4)) : files.get(a);
      return f ? route.fulfill({ status: 200, contentType: 'application/octet-stream', headers: { 'access-control-allow-origin': '*' }, body: f.bytes }) : notFound(route);
    }
    if (p === '/2/files/upload') {
      const a = arg(), cur = files.get(a.path), conflict = () => json(route, 409, { error_summary: 'path/conflict/file/.', error: { '.tag': 'path' } });
      if (a.mode === 'add' && cur) return conflict();
      if (a.mode && a.mode['.tag'] === 'update' && (!cur || cur.rev !== a.mode.update)) return conflict();
      const rev = 'r' + (++n).toString(16).padStart(9, '0');
      files.set(a.path, { bytes: req.postDataBuffer() || Buffer.alloc(0), rev, at: Date.now() });
      return json(route, 200, { rev });
    }
    if (p === '/2/files/delete_v2') { files.delete(body().path); return json(route, 200, {}); }
    if (p === '/2/files/list_folder') {
      const dir = body().path;
      if (!dir) return json(route, 200, { entries: [...new Set([...files.keys()].map(k => k.split('/')[1]))].map(name => ({ '.tag': 'folder', name })), has_more: false });
      const inside = [...files.entries()].filter(([k]) => k.startsWith(dir + '/') && !k.slice(dir.length + 1).includes('/'));
      if (!inside.length && ![...files.keys()].some(k => k.startsWith(dir + '/'))) return notFound(route);
      return json(route, 200, { entries: inside.map(([k, f]) => ({ '.tag': 'file', name: k.slice(dir.length + 1), server_modified: new Date(f.at).toISOString() })), has_more: false });
    }
    return json(route, 400, { error_summary: 'unknown endpoint ' + p });
  };
  return { files, log, handler };
}


(async () => {
  // the Dropbox route on its own: a copy of the app built with no relay address
  require('child_process').execFileSync('node', [path.join(__dirname, 'build.js')], { env: { ...process.env, RELAY_URL: '', OUT: 'index.plain.html' } });
  const html = fs.readFileSync(path.join(__dirname, 'index.plain.html'));
  const server = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(html); }).listen(0);
  const url = 'http://localhost:' + server.address().port + '/';
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox', '--disable-features=WebRtcHideLocalIpsWithMdns', '--allow-loopback-in-peer-connection'] });
  const dbx = fakeDropbox(), errors = [];
  const device = async label => {
    const ctx = await browser.newContext({ viewport: { width: 420, height: 950 }, acceptDownloads: true });
    await ctx.addInitScript(() => { delete window.showSaveFilePicker; delete window.showDirectoryPicker; });
    await ctx.route(/dropbox(api)?\.com/, dbx.handler);
    const page = await ctx.newPage();
    page.on('pageerror', e => errors.push(label + ': ' + e)); page.on('console', m => { if (m.type() === 'error' && !/409|400|401|ERR_FAILED/.test(m.text())) errors.push(label + ': ' + m.text()); });
    await page.goto(url); await page.waitForSelector('#new-vault');
    return { page, label, ctx,
      toast: t => page.waitForFunction(x => document.querySelector('#toast').textContent.includes(x), t, { timeout: 30000 }).catch(async () => { throw new Error('wanted toast "' + t + '", it says "' + await page.textContent('#toast') + '"'); }),
      signIn: async () => { await page.fill('#dbx-key', 'testappkey123'); await page.waitForFunction(() => document.querySelector('#dbx-open').href.includes('code_challenge=')); await page.fill('#dbx-code', 'GOODCODE'); await page.click('#dbx-go'); },
      send: async () => { await page.click('#to-files'); await page.click('#tab-send'); await page.waitForSelector('#meet'); },
      rename: async n => { await page.click('#meet-rename'); await page.fill('#meet-name', n); await page.click('#meet-name-ok'); await page.waitForFunction(x => document.querySelector('#meet-me').textContent.includes(x), n); },
      sees: (n, t) => page.waitForFunction(([n, t]) => [...document.querySelectorAll('#meet-list > div')].some(r => r.textContent.includes(n) && r.textContent.includes(t)), [n, t], { timeout: 40000 }),
      dial: n => page.click('#meet-list > div:has-text("' + n + '") button') };
  };
  const step = s => console.log('ok  ', s);
  const A = await device('A'), B = await device('B');

  // with no Dropbox vault open, the panel says what is needed and the code route is still there
  await A.page.click('#tab-send'); assert(await A.page.isVisible('#meet-off')); assert.strictEqual(await A.page.textContent('#f-connect'), 'Connect to a device');

  // one vault on both devices, joined through Dropbox
  await A.page.click('#tab-notes'); await A.page.click('#new-vault'); await A.page.fill('#cv-name', 'Shared'); await A.page.fill('#cv-pass', PASS); await A.page.fill('#cv-pass2', PASS); await A.page.click('#cv-go');
  await A.page.waitForSelector('#rc-sk', { timeout: 90000 }); const sk = await A.page.textContent('#rc-sk'); await A.page.check('#rc-chk'); await A.page.click('#rc-go'); await A.page.waitForSelector('#new-note');
  await A.page.click('#settings'); await A.page.click('#set-dbxon'); await A.signIn(); await A.toast('up to date');
  await B.page.click('#add-dropbox'); await B.signIn(); await B.page.waitForSelector('#ul-sk'); await B.page.fill('#ul-sk', sk); await B.page.fill('#ul-pass', PASS); await B.page.click('#ul-go'); await B.page.waitForSelector('#new-note', { timeout: 90000 });

  // ---- the devices find each other ----
  await A.send(); await A.rename('Office PC'); assert(await A.page.isVisible('#meet-none') || await A.page.locator('#meet-list').count());
  await B.send(); await B.rename('My iPhone');
  await A.sees('My iPhone', 'Here now'); await B.sees('Office PC', 'Here now');
  assert.strictEqual(await A.page.textContent('#f-connect'), 'Connect another way, with a code');
  const names = () => [...dbx.files.keys()].filter(k => k.startsWith('/_devices/')).map(k => k.slice(10));
  assert.strictEqual(names().filter(n => n.startsWith('p.')).length, 2, 'one presence file per device, old names removed: ' + names());
  const leak = [...dbx.files.entries()].filter(([k]) => k.startsWith('/_devices/')).map(([k, f]) => k + f.bytes.toString('latin1')).join('\n'); assert(!leak.includes(sk) && !leak.includes(PASS));
  step('two devices on the same Dropbox folder see each other by name, with nothing secret in the meeting folder');

  // ---- one tap connects, with no code, and the link is verified by the vault key ----
  await A.dial('My iPhone');
  await A.page.waitForSelector('#f-linked', { timeout: 60000 }); await B.page.waitForSelector('#f-linked', { timeout: 60000 });
  assert((await A.page.textContent('#f-linked')).includes('My iPhone')); assert((await B.page.textContent('#f-linked')).includes('Office PC'));
  assert(await A.page.isVisible('#f-check-verified') && await B.page.isVisible('#f-check-verified')); assert.strictEqual(await A.page.locator('#pair-code').count(), 0);
  assert.strictEqual(names().filter(n => n.startsWith('m.')).length, 0, 'the notes the devices left each other are removed');
  const doc = Buffer.from('through the meeting point '.repeat(4000));
  await A.page.setInputFiles('#f-add', { name: 'doc.txt', mimeType: 'text/plain', buffer: doc }); await A.page.click('#f-send'); await B.page.waitForSelector('#f-accept'); await B.page.click('#f-accept');
  await B.page.waitForFunction(() => (document.querySelector('#f-result')?.textContent || '').includes('Received 1 file'), null, { timeout: 60000 });
  assert.strictEqual(await B.page.evaluate(async () => F.result.kept[0].blob.text()), doc.toString());
  await B.page.fill('#t-text', 'hello back'); await B.page.click('#t-send'); await A.page.waitForFunction(() => (document.querySelector('#t-received .t-in') || {}).value === 'hello back', null, { timeout: 20000 }).catch(async () => { throw new Error('text not shown; A toast: ' + await A.page.textContent('#toast') + ' | B toast: ' + await B.page.textContent('#toast') + ' | A texts: ' + await A.page.evaluate(() => JSON.stringify([F.texts.length, !!F.link, S.view]))); });
  step('one tap connects the two with no code; the link is verified by the vault key; a file and text cross it');

  // ---- a deliberate disconnect is not treated as a fault; an accidental drop is redialled once, by one side ----
  await B.page.click('#f-disconnect'); await A.toast('The other device disconnected'); await A.page.waitForSelector('#f-connect'); assert.strictEqual(await A.page.locator('#f-dropped').count(), 0);
  await A.page.waitForTimeout(7000); assert.strictEqual(await A.page.locator('#f-linked').count(), 0, 'no reconnect after a deliberate disconnect'); assert.strictEqual(await B.page.locator('#f-linked').count(), 0);
  await B.sees('Office PC', 'Here now'); await B.dial('Office PC'); await A.page.waitForSelector('#f-linked', { timeout: 60000 }); await B.page.waitForSelector('#f-linked');
  step('a deliberate disconnect ends quietly on both devices and is not redialled');
  // the link is cut without a goodbye, as a fault would: the device left behind dials again by itself, once
  const idA = await A.page.evaluate(() => ME), idB = await B.page.evaluate(() => ME), [low, high] = idA < idB ? [A, B] : [B, A];
  await high.page.evaluate(() => F.link.close()); await low.page.waitForSelector('#f-dropped');
  assert((await low.page.textContent('#f-droplog')).includes('ended:'));
  await low.page.waitForSelector('#f-linked', { timeout: 60000 }); await high.page.waitForSelector('#f-linked', { timeout: 60000 });
  assert.strictEqual(await low.page.locator('#f-dropped').count(), 0);
  step('a link cut without warning is explained, then redialled automatically with no taps');


  // ---- a transfer cut off by a lost connection pauses, then finishes by itself after the automatic reconnect ----
  const parts = [1, 2, 3, 4, 5, 6].map(i => ({ name: 'part' + i + '.bin', mimeType: 'application/octet-stream', buffer: Buffer.alloc(2000000, i) }));
  await A.page.setInputFiles('#f-add', parts);
  await B.page.evaluate(() => { const iv = setInterval(() => { if (F.inc && F.inc.names.length >= 2 && F.link) { clearInterval(iv); F.link.drop(); } }, 1); });
  await A.page.evaluate(() => { const iv = setInterval(() => { if (F.result && F.result.paused) { clearInterval(iv); window.__pause = { left: F.picked.length, text: F.result.text }; } }, 1); });
  await A.page.click('#f-send'); await B.page.waitForSelector('#f-accept'); await B.page.click('#f-accept');
  // looked at from inside the page: a quick reconnect can end the pause before the test would see it
  await A.page.waitForFunction(() => window.__pause, null, { timeout: 30000 }); const { left, text: pausedText } = await A.page.evaluate(() => window.__pause);
  assert(left >= 1 && left <= 4, 'files that fully arrived are not queued again: ' + left + ' left'); assert(pausedText.includes('carries on by itself'));
  await B.page.waitForFunction(() => (document.querySelector('#f-result')?.textContent || '').includes('Received 6 files'), null, { timeout: 120000 });
  await A.page.waitForFunction(() => (document.querySelector('#f-result')?.textContent || '').includes('Sent 6 files'), null, { timeout: 30000 });
  assert((await A.page.textContent('#f-result')).includes('carried on after reconnecting')); assert((await B.page.textContent('#f-result')).includes('carried on after reconnecting'));
  const arrived = await B.page.evaluate(async () => Promise.all(F.result.kept.map(async k => { const b = new Uint8Array(await k.blob.arrayBuffer()); return k.path + ':' + b.length + ':' + b[0] + ':' + b[b.length - 1] + ':' + b.every(x => x === b[0]); })));
  assert.deepStrictEqual(arrived.sort(), [1, 2, 3, 4, 5, 6].map(i => 'part' + i + '.bin:2000000:' + i + ':' + i + ':true'), 'each file arrived once, whole and correct');
  assert.strictEqual(await A.page.evaluate(() => F.picked.length + (F.retry ? 1 : 0)), 0); assert.strictEqual(await B.page.evaluate(() => F.resumeIn), null);
  step('a transfer interrupted by a lost connection pauses on both devices, reconnects, and finishes without sending completed files again');

  // the same, with the sender slow to notice: its next piece is held up until after the devices are connected again
  await A.page.click('#f-clear').catch(() => {}); await A.page.evaluate(() => { F.picked = []; F.result = null; renderFiles(); }); await B.page.evaluate(() => { F.result = null; renderFiles(); });
  await A.page.setInputFiles('#f-add', parts);
  await A.page.evaluate(() => { const l = F.link, send = l.sendBytes; let n = 0; l.sendBytes = async b => { if (++n === 300) { l.drop(); await new Promise(r => { const iv = setInterval(() => { if (F.link && F.link !== l) { clearInterval(iv); setTimeout(r, 1500); } }, 20); }); throw new Error('The connection to the other device closed.'); } return send(b); }; });
  await A.page.click('#f-send'); await B.page.waitForSelector('#f-accept'); await B.page.click('#f-accept');
  await B.page.waitForFunction(() => (document.querySelector('#f-result')?.textContent || '').includes('Received 6 files'), null, { timeout: 90000 });
  await A.page.waitForFunction(() => (document.querySelector('#f-result')?.textContent || '').includes('Sent 6 files'), null, { timeout: 30000 });
  assert.deepStrictEqual(await B.page.evaluate(() => F.result.kept.map(k => k.path + ':' + k.blob.size).sort()), [1, 2, 3, 4, 5, 6].map(i => 'part' + i + '.bin:2000000'), 'nothing arrives twice, even when the last "got it" was lost');
  step('a transfer still carries on when the devices reconnect before the sender has noticed the drop');

  // ---- a tampered note is still usable but no longer counts as verified; an offline device cannot be dialled ----
  await A.page.click('#f-disconnect'); await B.page.waitForSelector('#f-connect'); await A.page.waitForSelector('#f-connect');
  const tamper = async route => {
    const req = route.request();
    if (new URL(req.url()).pathname === '/2/files/upload' && /\.offer\.json/.test(req.headers()['dropbox-api-arg'])) {
      const a = JSON.parse(req.headers()['dropbox-api-arg']), o = JSON.parse(req.postData()); o.sig = o.sig.slice(0, -4) + 'AAA=';
      dbx.files.set(a.path, { bytes: Buffer.from(JSON.stringify(o)), rev: 'rx' + Date.now(), at: Date.now() });
      return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: '{"rev":"rx"}' });
    }
    return dbx.handler(route);
  };
  await A.ctx.unroute(/dropbox(api)?\.com/); await A.ctx.route(/dropbox(api)?\.com/, tamper);
  await A.sees('My iPhone', 'Here now'); await A.dial('My iPhone'); await A.page.waitForSelector('#f-linked', { timeout: 60000 }); await B.page.waitForSelector('#f-linked', { timeout: 60000 });
  assert.strictEqual(await B.page.locator('#f-check-verified').count(), 0, 'a note whose signature does not check is not called verified'); const w = await B.page.textContent('#f-check-words'); assert.strictEqual(w.split(' ').length, 4);
  assert(await A.page.isVisible('#f-check-verified'), 'the reply was genuine, so the dialling side is verified');
  await A.page.click('#f-disconnect'); await B.page.waitForSelector('#f-connect');
  await B.page.click('#tab-notes'); await B.page.click('#lock'); await B.page.waitForSelector('[data-open]');
  for (const [k, f] of dbx.files) if (k.includes('/_devices/p.') && f !== undefined) { const mine = await A.page.evaluate(() => ME); if (!k.includes('p.' + mine + '.')) f.at = Date.now() - 300000; }
  await A.sees('My iPhone', 'Last here'); assert(await A.page.isDisabled('#meet-list > div:has-text("My iPhone") button'));
  step('a tampered connection note is not treated as verified (safety words are shown instead); a device that has gone cannot be dialled');

  assert.deepStrictEqual(errors, [], 'page errors: ' + errors.join(' | '));
  await browser.close(); server.close();
  console.log('ALL MEETING-POINT CHECKS PASSED');
})().catch(e => { console.error('MEET TEST FAIL:', String(e && e.stack || e).slice(0, 900)); process.exit(1); });
