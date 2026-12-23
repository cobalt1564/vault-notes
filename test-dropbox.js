// Two browsers ("devices") syncing one vault through a simulated Dropbox.
// The simulation follows Dropbox's documented HTTP behaviour; it is not the real service.
const { chromium } = require('/opt/npm-tools/node_modules/playwright');
const assert = require('assert');
const fs = require('fs'), path = require('path'), http = require('http');
const PASS = 'lamp river cactus violin orbit mango', PASS2 = PASS + ' seven';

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
      files.set(a.path, { bytes: req.postDataBuffer() || Buffer.alloc(0), rev });
      return json(route, 200, { rev });
    }
    if (p === '/2/files/delete_v2') { files.delete(body().path); return json(route, 200, {}); }
    if (p === '/2/files/list_folder') return json(route, 200, { entries: [...new Set([...files.keys()].map(k => k.split('/')[1]))].map(name => ({ '.tag': 'folder', name })), has_more: false });
    return json(route, 400, { error_summary: 'unknown endpoint ' + p });
  };
  return { files, log, handler };
}

(async () => {
  const html = fs.readFileSync(path.join(__dirname, 'index.html'));
  const server = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(html); }).listen(0);
  const url = 'http://localhost:' + server.address().port + '/';
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const dbx = fakeDropbox(), errors = [];
  const device = async label => {
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 820 }, acceptDownloads: true });
    await ctx.route(/dropbox(api)?\.com/, dbx.handler);
    const page = await ctx.newPage();
    page.on('pageerror', e => errors.push(label + ': ' + e)); page.on('console', m => { if (m.type() === 'error' && !/409|400|401|ERR_FAILED/.test(m.text())) errors.push(label + ': ' + m.text()); });
    await page.goto(url); await page.waitForSelector('#new-vault');
    const d = { page,
      toast: t => page.waitForFunction(x => document.querySelector('#toast').textContent.includes(x), t),
      saved: () => page.waitForFunction(() => document.querySelector('#ed-status')?.textContent === 'Saved and encrypted'),
      sync: async () => { await page.evaluate(() => { document.querySelector('#toast').textContent = ''; }); await page.click('#sync-btn'); await page.waitForFunction(() => /Synced:|up to date|problem|failed|reached|refused|busy/.test(document.querySelector('#toast').textContent) && document.querySelector('#sync-btn').textContent !== 'Syncing…'); return page.textContent('#toast'); },
      titles: () => page.$$eval('#list .item .t', els => els.map(e => e.textContent).sort()),
      open: async title => { await page.click('#list .item:has-text("' + title + '")'); await page.waitForFunction(t => document.querySelector('#rd-title')?.textContent === t, title); await page.click('#ed-mode'); },
      signIn: async code => { await page.fill('#dbx-key', 'testappkey123'); await page.waitForFunction(() => document.querySelector('#dbx-open').href.includes('code_challenge=')); await page.fill('#dbx-code', code); await page.click('#dbx-go'); } };
    return d;
  };
  const step = s => console.log('ok  ', s);
  const A = await device('A'), B = await device('B');

  // device A: a vault with two notes and a file, then connect Dropbox
  await A.page.click('#new-vault'); await A.page.fill('#cv-name', 'Shared'); await A.page.fill('#cv-pass', PASS); await A.page.fill('#cv-pass2', PASS); await A.page.click('#cv-go');
  await A.page.waitForSelector('#rc-sk'); const sk = await A.page.textContent('#rc-sk'); await A.page.check('#rc-chk'); await A.page.click('#rc-go'); await A.page.waitForSelector('#new-note');
  assert(await A.page.isHidden('#sync-btn'), 'no sync button until connected');
  await A.page.click('#new-note'); await A.page.fill('#ed-title', 'Boiler ZEBRAQUARTZ'); await A.page.fill('#ed-body', 'SECRETLINE one'); await A.saved();
  await A.page.setInputFiles('#att-file', [{ name: 'manual.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 PDFMARKERTEXT') }]);
  await A.page.waitForFunction(() => document.querySelectorAll('#ed-atts .arow').length === 1); await A.saved();
  await A.page.click('#new-note'); await A.page.fill('#ed-title', 'Passport'); await A.page.fill('#ed-body', 'renew by June'); await A.saved();
  await A.page.click('#settings'); await A.page.click('#set-dbxon');
  const href = await A.page.evaluate(async () => { const k = document.querySelector('#dbx-key'); k.value = 'testappkey123'; k.dispatchEvent(new Event('input')); await new Promise(r => setTimeout(r, 200)); return document.querySelector('#dbx-open').href; });
  const q = new URL(href).searchParams;
  assert(href.startsWith('https://www.dropbox.com/oauth2/authorize?')); assert.strictEqual(q.get('client_id'), 'testappkey123'); assert.strictEqual(q.get('response_type'), 'code');
  assert.strictEqual(q.get('code_challenge_method'), 'S256'); assert(q.get('code_challenge').length >= 43); assert.strictEqual(q.get('token_access_type'), 'offline'); assert(!q.has('redirect_uri') && !q.has('client_secret'));
  await A.signIn('BADCODE'); await A.toast('did not accept');
  await A.page.fill('#dbx-code', 'GOODCODE'); await A.page.click('#dbx-go'); await A.toast('Synced:');
  await A.page.waitForFunction(() => document.querySelector('#sync-btn').textContent === 'Synced');
  const dump = () => [...dbx.files.entries()].map(([k, f]) => k + '\n' + f.bytes.toString('latin1')).join('\n');
  for (const needle of ['ZEBRAQUARTZ', 'SECRETLINE', 'Passport', 'renew by June', 'manual.pdf', 'PDFMARKERTEXT', PASS, sk, sk.replace(/-/g, ''), 'rt-1'])
    assert(!dump().includes(needle), 'Dropbox folder leaks: ' + needle);
  const names = [...dbx.files.keys()].map(k => k.replace(/^\/[^/]+\//, '').replace(/[0-9a-z]+-[0-9a-f]{8}\.json$/, '*.json').replace(/^blob\/.*/, 'blob/*')).sort();
  assert.deepStrictEqual(names, ['blob/*', 'index.json', 'seg/*.json']);
  const stored = await A.page.evaluate(() => JSON.stringify(S.vault.sync.dropbox, (k, v) => v instanceof Uint8Array ? '<bytes>' : v));
  assert(!stored.includes('rt-1') && !stored.includes('at-first'), 'the Dropbox sign-in is stored encrypted on the device');
  assert((await A.page.evaluate(() => recoverySheet(S.vault))).includes('Dropbox app key: testappkey123'));
  step('connect Dropbox with the copy-code sign-in; wrong code refused; folder holds 3 files, all ciphertext; token stored encrypted');

  // device B: add the vault from Dropbox, needs Secret Key and passphrase, receives everything
  await B.page.click('#add-dropbox'); await B.signIn('GOODCODE');
  await B.page.waitForSelector('#ul-sk'); assert((await B.page.textContent('h1')).includes('Shared'));
  await B.page.fill('#ul-sk', sk); await B.page.fill('#ul-pass', 'wrong wrong wrong'); await B.page.click('#ul-go'); await B.toast('do not open');
  await B.page.fill('#ul-pass', PASS); await B.page.click('#ul-go'); await B.page.waitForSelector('#new-note');
  await B.page.waitForFunction(() => document.querySelectorAll('#list .item').length === 2);
  assert.deepStrictEqual(await B.titles(), ['Boiler ZEBRAQUARTZ', 'Passport']);
  await B.open('Boiler ZEBRAQUARTZ'); await B.page.click('#ed-atts .arow >> text=Open'); await B.page.waitForSelector('.modal');
  const [dl] = await Promise.all([B.page.waitForEvent('download'), B.page.click('.modal .btn.primary')]);
  assert.strictEqual(fs.readFileSync(await dl.path(), 'utf8'), '%PDF-1.4 PDFMARKERTEXT'); await B.page.click('.modal >> text=Close');
  step('second device added from Dropbox: wrong passphrase refused, then notes and the attachment arrive intact');

  // a plain edit on B reaches A, and A's open editor updates itself
  await A.open('Passport');
  await B.open('Passport'); await B.page.fill('#ed-body', 'renew by June. Photos done.'); await B.saved(); await B.sync();
  const t1 = await A.sync(); assert(/Synced: 2 received, 0 sent\./.test(t1), 'note plus its ordinary history entry arrive, nothing kept as a conflict: ' + t1);
  await A.page.waitForFunction(() => document.querySelector('#ed-body').value === 'renew by June. Photos done.');
  await A.page.click('#ed-history'); await A.page.waitForSelector('#hist-restore');
  assert.strictEqual(await A.page.locator('.vlist button').count(), 1); assert(!(await A.page.textContent('.modal')).includes('Changed on another device'), 'a plain update is not treated as a conflict');
  await A.page.click('.modal >> text=Close');
  step('an edit on one device appears on the other, including in an open note, with no spurious history');

  // both change the same note before syncing: later wins everywhere, the other is kept in History
  await A.page.fill('#ed-body', 'A wrote this first'); await A.saved();
  await new Promise(r => setTimeout(r, 30));
  await B.page.fill('#ed-body', 'B wrote this second'); await B.saved();
  await A.sync(); assert((await B.sync()).includes('kept in History')); await A.sync();
  for (const d of [A, B]) {
    await d.page.waitForFunction(() => document.querySelector('#ed-body').value === 'B wrote this second');
    await d.page.click('#ed-history'); await d.page.waitForSelector('#hist-restore');
    const txt = await d.page.textContent('.modal'); assert(txt.includes('Changed on another device') && txt.includes('A wrote this first'), 'conflict copy visible in History');
    assert.strictEqual(await d.page.locator('.vlist button:has-text("Changed on another device")').count(), 1, 'kept exactly once');
    await d.page.click('.modal >> text=Close');
  }
  step('same note changed on both devices: the later edit wins on both, the earlier one is kept once in History');

  // automatic sync after a save, without pressing anything
  await B.page.fill('#ed-title', 'Passport renewal'); await B.saved();
  await B.page.waitForFunction(() => document.querySelector('#sync-btn').textContent === 'Syncing…', null, { timeout: 8000 });
  await B.page.waitForFunction(() => document.querySelector('#sync-btn').textContent === 'Synced');
  await A.sync(); await A.page.waitForFunction(() => document.querySelector('#ed-title').value === 'Passport renewal');
  step('saving triggers a sync by itself a few seconds later');

  // permanent delete on B removes the note, its file and its Dropbox file for A too
  await B.open('Boiler ZEBRAQUARTZ'); await B.page.click('#ed-trash'); await B.page.click('#nav >> text=Trash'); await B.page.click('#list .item');
  await B.page.click('#ed-purge'); await B.page.click('.modal .btn.danger'); await B.page.waitForSelector('#list .empty'); await B.page.click('#nav >> text=All notes');
  await B.sync(); await A.sync();
  await A.page.waitForFunction(() => document.querySelectorAll('#list .item').length === 1);
  assert.deepStrictEqual(await A.titles(), ['Passport renewal']);
  assert(![...dbx.files.keys()].some(k => k.includes('/blob/')), 'attachment file removed from Dropbox');
  await B.sync(); assert.deepStrictEqual(await B.titles(), ['Passport renewal'], 'the deleted note does not come back');
  step('a permanent delete carries across and removes the attachment from the Dropbox folder');

  // the Dropbox side cannot forge a deletion
  const idxKey = [...dbx.files.keys()].find(k => k.endsWith('/index.json')), f = dbx.files.get(idxKey), idx = JSON.parse(f.bytes.toString());
  const note = idx.items.find(o => o.type === 'note');
  idx.items = idx.items.map(o => o === note ? { id: o.id, type: 'tomb', ref: '', was: 'note', mt: o.mt + 1e6, dv: 'zzzz', sig: o.sig } : o);
  dbx.files.set(idxKey, { bytes: Buffer.from(JSON.stringify(idx)), rev: 'rforged001' });
  await A.page.evaluate(() => { document.querySelector('#toast').textContent = ''; }); await A.page.click('#sync-btn'); await A.toast('failed their integrity check');
  assert.deepStrictEqual(await A.titles(), ['Passport renewal'], 'forged deletion ignored');
  await A.page.fill('#ed-body', 'still here'); await A.saved(); await A.sync(); await B.sync();
  await B.open('Passport renewal'); assert.strictEqual(await B.page.inputValue('#ed-body'), 'still here');
  step('a deletion forged inside the Dropbox folder is rejected and the note survives');

  // passphrase changed on A reaches B
  await A.page.click('#settings'); await A.page.click('#set-pass'); await A.page.click('#warn-ok'); await A.page.fill('#ask-pass', PASS); await A.page.click('.modal button[type=submit]');
  await A.page.fill('#np-1', PASS2); await A.page.fill('#np-2', PASS2); await A.page.check('#np-ok'); await A.page.click('.modal button[type=submit]'); await A.toast('Passphrase changed');
  await A.sync(); await B.sync();
  await B.page.click('#lock'); await B.page.click('[data-open]'); await B.page.fill('#ul-pass', PASS); await B.page.click('#ul-go'); await B.toast('do not open');
  await B.page.fill('#ul-pass', PASS2); await B.page.click('#ul-go'); await B.page.waitForSelector('#list .item');
  step('a passphrase change on one device applies on the other after sync');

  // reconnects after a restart using the stored sign-in; disconnect hides sync
  await B.page.reload(); await B.page.waitForSelector('[data-open]'); await B.page.click('[data-open]'); await B.page.fill('#ul-pass', PASS2); await B.page.click('#ul-go'); await B.page.waitForSelector('#sync-btn:not([hidden])');
  assert((await B.sync()).match(/Synced|up to date/)); assert(dbx.log.filter(p => p === '/oauth2/token').length >= 3, 'used the stored sign-in to get a fresh token');
  await B.page.click('#settings'); await B.page.click('#set-dbxkey'); assert.strictEqual(await B.page.textContent('#dbx-key-val'), 'testappkey123'); await B.page.click('.modal .btn.primary');
  await B.page.click('#settings'); await B.page.click('#set-dbxoff'); await B.page.click('.modal .btn.danger'); await B.toast('disconnected');
  assert(await B.page.isHidden('#sync-btn')); assert.deepStrictEqual(await B.titles(), ['Passport renewal'], 'notes stay after disconnecting');
  step('sync resumes after a restart without signing in again; disconnecting keeps the notes');

  // offline: a failed sync reports a problem and loses nothing, then recovers
  await A.page.context().unroute(/dropbox(api)?\.com/); await A.page.context().route(/dropbox(api)?\.com/, r => r.abort());
  await A.page.fill('#ed-body', 'typed while offline'); await A.saved();
  await A.page.evaluate(() => { document.querySelector('#toast').textContent = ''; }); await A.page.click('#sync-btn'); await A.toast('could not be reached');
  await A.page.waitForFunction(() => document.querySelector('#sync-btn').textContent === 'Sync problem');
  await A.page.context().unroute(/dropbox(api)?\.com/); await A.page.context().route(/dropbox(api)?\.com/, dbx.handler);
  assert((await A.sync()).includes('1 sent'));
  step('with no connection the app keeps working and catches up afterwards');

  assert.deepStrictEqual(errors, [], 'console errors: ' + errors.join(' | '));
  console.log('ALL DROPBOX CHECKS PASSED');
  await browser.close(); server.close();
})().catch(e => { console.error('DROPBOX TEST FAIL:', (e.message || e).toString().split('\n').slice(0, 12).join('\n')); process.exit(1); });
