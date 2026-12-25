// End-to-end test of the built index.html in headless Chrome.
const { chromium } = require('/opt/npm-tools/node_modules/playwright');
const assert = require('assert');
const fs = require('fs'), path = require('path'), http = require('http');
const PASS = 'lamp river cactus violin orbit mango', TITLE = 'Boiler service ZEBRAQUARTZ', BODY = '# Checklist\n- [ ] call engineer\n- [x] find manual\nplain SECRETLINE text';

(async () => {
  const html = fs.readFileSync(path.join(__dirname, 'index.html'));
  const server = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(html); }).listen(0);
  const url = 'http://localhost:' + server.address().port + '/';
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 800 }, acceptDownloads: true });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', e => errors.push(String(e))); page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  fs.mkdirSync(path.join(__dirname, 'shots'), { recursive: true });
  const shot = n => page.screenshot({ path: path.join(__dirname, 'shots', n + '.png') });
  const saved = () => page.waitForFunction(() => document.querySelector('#ed-status')?.textContent === 'Saved and encrypted');
  const step = s => console.log('ok  ', s);

  await page.goto(url);
  await page.waitForSelector('#new-vault');
  assert((await page.textContent('body')).includes('v0.30.0'));
  await shot('1-picker-empty');

  // create: a weak password, and a hint containing the password, are pointed out before going ahead
  await page.click('#new-vault');
  await page.fill('#cv-name', 'Personal'); await page.fill('#cv-pass', 'short'); await page.fill('#cv-pass2', 'short'); await page.click('#cv-go');
  await page.waitForFunction(() => document.querySelector('#weak-note').textContent.includes('password is weak'));
  await page.fill('#cv-pass', PASS); await page.fill('#cv-pass2', PASS); await page.fill('#cv-hint', 'it is ' + PASS); await page.click('#cv-go');
  await page.waitForFunction(() => document.querySelector('#weak-note').textContent.includes('Your hint gives the password away'));
  await page.fill('#cv-hint', 'six things on the kitchen shelf'); await shot('2-create'); await page.click('#cv-go');
  await page.waitForSelector('#rc-sk');
  const sk1 = await page.textContent('#rc-sk');
  assert(/^V1-/.test(sk1)); assert(await page.isDisabled('#rc-go'));
  await shot('3-recovery');
  await page.check('#rc-chk'); await page.click('#rc-go'); await page.waitForSelector('#new-note');
  assert.strictEqual(await page.evaluate(() => S.vault.header.kdf.alg), 'Argon2id+HKDF', 'new vaults use Argon2id');
  step('create vault with spaces in passphrase, hint, Secret Key ' + sk1.slice(0, 8) + '…');

  // note with folder, tags, sensitive field, attachment
  await page.click('#new-note');
  await page.fill('#ed-title', TITLE); await page.fill('#ed-body', BODY);
  await page.fill('#ed-folder', 'Home/Bills'); await page.fill('#ed-tags', 'boiler, 2026');
  await page.click('summary:has-text("Sensitive fields")'); await page.click('#add-field');
  await page.fill('#fl-0', 'Account number'); await page.fill('#fv-0', 'ACCT-99887766');
  await saved();
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  await page.setInputFiles('#att-file', [{ name: 'receipt.png', mimeType: 'image/png', buffer: png }, { name: 'manual.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 PDFMARKERTEXT') }]);
  await page.waitForFunction(() => document.querySelectorAll('#ed-atts .arow').length === 2); await saved();
  await shot('4-editor');
  step('note with folder, tags, sensitive field and two attachments');

  // nothing readable in storage
  const leak = await page.evaluate(async needles => {
    const db = await new Promise(r => { const q = indexedDB.open('vaultnotes'); q.onsuccess = () => r(q.result); });
    const all = s => new Promise(r => { const q = db.transaction(s).objectStore(s).getAll(); q.onsuccess = () => r(q.result); });
    const items = await all('items'), vaults = await all('vaults');
    let blob = JSON.stringify(vaults, (k, v) => v instanceof Uint8Array ? Array.from(v).map(c => String.fromCharCode(c)).join('') : v);
    for (const it of items) for (const u of [it.ct, it.wk.ct]) blob += Array.from(u).map(c => String.fromCharCode(c)).join('');
    blob += JSON.stringify(items.map(i => ({ id: i.id, type: i.type, ref: i.ref })));
    return { found: needles.filter(n => blob.includes(n)), types: items.map(i => i.type).sort(), keys: [...new Set(items.flatMap(i => Object.keys(i)))].sort() };
  }, [TITLE, 'ZEBRAQUARTZ', 'SECRETLINE', 'ACCT-99887766', 'Home/Bills', 'boiler', 'receipt.png', 'PDFMARKERTEXT', PASS]);
  assert.deepStrictEqual(leak.found, [], 'plaintext found in storage: ' + leak.found);
  assert.deepStrictEqual(leak.types, ['blob', 'blob', 'note']);
  assert.deepStrictEqual(leak.keys, ['ct', 'dv', 'id', 'iv', 'mt', 'ref', 'sig', 'type', 'vaultId', 'wk']);
  step('storage holds only ciphertext (title, body, tags, folder, field, file names, file contents all absent)');

  // pretend the note was last touched a while ago, so the next change keeps a version
  await page.evaluate(() => S.lastSnap.clear());
  // read mode tick box
  await page.click('#ed-mode'); await page.check('#todo-1'); await saved();
  await page.click('#ed-mode');
  assert((await page.inputValue('#ed-body')).includes('- [x] call engineer'));
  step('tick box in read mode updates the note');

  // history: this second change created a version of the first saved state; restore it
  await page.fill('#ed-title', 'Changed title'); await saved();
  await page.click('#ed-history'); await page.waitForSelector('#hist-restore');
  assert((await page.textContent('.modal pre')).includes('ZEBRAQUARTZ'));
  // compare that version with the note as it is now
  await page.click('.modal >> text=Close'); await page.fill('#ed-body', (await page.inputValue('#ed-body')) + ' plus NEWWORDS'); await page.fill('#ed-folder', 'Compare/Me'); await saved();
  await page.click('#ed-history'); await page.waitForSelector('#hist-restore'); await page.click('#hist-cmp');
  const added = await page.$$eval('#hist-text ins', e => e.map(x => x.textContent.trim())), gone = await page.$$eval('#hist-text del', e => e.map(x => x.textContent.trim())); assert(added.includes('plus NEWWORDS'), JSON.stringify([added, gone])); assert(!gone.join(' ').includes('NEWWORDS'));
  const other = await page.textContent('#hist-other'); assert(other.includes('Title: was "' + TITLE + '", now "Changed title"'), other); assert(other.includes('Folder: was'), other);
  assert.deepStrictEqual(await page.evaluate(() => [diffText('a b c', 'a x c').map(p => p.join('')).join('|'), diffText('', 'new').length, diffText('same', 'same').length]), ['=a |-b|+x|= c', 1, 1]);
  await page.click('#hist-view'); assert((await page.textContent('.modal pre')).includes('ZEBRAQUARTZ')); assert.strictEqual(await page.locator('#hist-text ins').count(), 0);
  await shot('5-history');
  await page.click('#hist-restore');
  await page.waitForFunction(t => document.querySelector('#ed-title')?.value === t, TITLE);
  assert((await page.inputValue('#ed-body')).includes('- [ ] call engineer'));
  step('version history lists the earlier version and restores it');

  // open image attachment
  await page.click('#ed-atts .arow >> text=Open'); await page.waitForSelector('.modal img');
  assert(await page.evaluate(() => new Promise(r => { const i = document.querySelector('.modal img'); i.complete ? r(i.naturalWidth === 1) : i.onload = () => r(i.naturalWidth === 1); })));
  await page.click('.modal >> text=Close');
  step('encrypted image decrypts and displays');

  // trash and restore
  await page.click('#ed-trash'); await page.waitForSelector('#list .empty');
  await page.click('#nav >> text=Trash'); await page.click('#list .item'); await page.click('#ed-restore');
  await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('restored'));
  step('trash and restore');

  // list, search, folder filter
  await page.click('#ed-back'); await page.fill('#search', 'acct'); assert.strictEqual(await page.locator('#list .item').count(), 0, 'sensitive values are not searchable');
  await page.fill('#search', 'secretline'); assert.strictEqual(await page.locator('#list .item').count(), 1);
  await page.fill('#search', ''); await page.click('#nav >> text=Home/Bills'); assert.strictEqual(await page.locator('#list .item').count(), 1);
  await shot('6-list');
  step('search and folder filter');

  // lock, hint on unlock screen, wrong then right passphrase
  await page.click('#lock'); await page.waitForSelector('[data-open]');
  assert(!(await page.content()).includes('ZEBRAQUARTZ'), 'no plaintext left in the page after lock');
  await page.click('[data-open]');
  assert((await page.textContent('#ul-hint')).includes('six things on the kitchen shelf'));
  await shot('7-unlock');
  await page.fill('#ul-pass', 'wrong wrong wrong'); await page.click('#ul-go');
  await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('do not open'));
  await page.fill('#ul-pass', PASS); await page.click('#ul-go'); await page.waitForSelector('#list .item');
  step('lock clears the page; hint shown; wrong passphrase refused; right one opens');

  // PIN quick lock
  await page.click('#settings'); await shot('8-settings'); await page.click('#set-pin'); await page.fill('#pin-new', '481632'); await page.click('.modal >> text=Set PIN');
  await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('PIN set'));
  await page.click('#lock'); await page.waitForSelector('#pin-in');
  await page.fill('#pin-in', '000000'); await page.click('#pin-go');
  await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('Wrong PIN'));
  await page.fill('#pin-in', '481632'); await page.click('#pin-go'); await page.waitForSelector('#list .item');
  step('PIN quick lock: wrong PIN refused, right PIN reopens');

  // biometric unlock, using Chrome's virtual platform authenticator
  const cdp = await ctx.newCDPSession(page); await cdp.send('WebAuthn.enable');
  const bioAuth = (await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true, hasPrf: true } })).authenticatorId;
  await page.click('#settings'); await page.click('#set-pinoff');
  const toastHas = t => page.waitForFunction(x => document.querySelector('#toast').textContent.includes(x), t);
  const stored = () => page.evaluate(async () => { const db = await new Promise(r => { const q = indexedDB.open('vaultnotes'); q.onsuccess = () => r(q.result); }); return new Promise(r => { const q = db.transaction('vaults').objectStore('vaults').getAll(); q.onsuccess = () => r(q.result.map(v => ({ sk: v.sk, mode: v.bio && v.bio.mode, hasBox: !!(v.bio && v.bio.box), hasSkBox: !!(v.bio && v.bio.skBox) }))[0]); }); });
  const setBio = async (mode, pin) => {
    await page.click('#settings'); await page.click('#set-bio'); await page.fill('#ask-pass', PASS); await page.click('.modal button[type=submit]');
    await page.check('#bio-m-' + mode); if (pin) await page.fill('#bio-pin', pin); await page.click('#bio-save');
    await toastHas(mode === 'off' ? 'Biometric unlock turned off' : 'Biometric unlock is on'); await page.evaluate(() => { document.querySelector('#toast').textContent = ''; });
  };
  const relock = async () => { await page.click('#lock'); await page.waitForSelector('[data-open]'); await page.click('[data-open]'); };

  await setBio('bio'); assert.deepStrictEqual(await stored(), { sk: sk1, mode: 'bio', hasBox: true, hasSkBox: false });
  await relock(); await shot('7b-bio-unlock'); assert.strictEqual(await page.locator('#ul-pass').count(), 0);
  await page.click('#ul-bio'); await page.waitForSelector('#list .item');
  await relock(); await page.click('#ul-usepass'); await page.fill('#ul-pass', PASS); await page.click('#ul-go'); await page.waitForSelector('#list .item');
  step('biometrics only: opens without the passphrase; passphrase fallback still works');

  await setBio('pin', '135790'); await relock();
  await page.fill('#ul-pin', '000000'); await page.click('#ul-bio'); await toastHas('Wrong PIN');
  await page.fill('#ul-pin', '135790'); await page.click('#ul-bio'); await page.waitForSelector('#list .item');
  step('biometrics + PIN: wrong PIN refused even with the biometric, right PIN opens');

  await setBio('pass'); assert.deepStrictEqual(await stored(), { sk: null, mode: 'bio+pass', hasBox: false, hasSkBox: true });
  await relock(); assert.strictEqual(await page.locator('#ul-sk').count(), 0); assert.strictEqual(await page.locator('#ul-bio').count(), 0);
  await page.fill('#ul-pass', 'wrong wrong wrong'); await page.click('#ul-go'); await toastHas('do not open');
  await page.fill('#ul-pass', PASS); await page.click('#ul-go'); await page.waitForSelector('#list .item');
  await page.click('#settings'); await page.click('#set-sk'); await page.fill('#ask-pass', PASS); await page.click('.modal button[type=submit]');
  await page.waitForSelector('#sk-val'); assert.strictEqual(await page.textContent('#sk-val'), sk1); await page.click('.modal .btn.primary');
  await relock(); await page.click('#ul-othersk'); await page.fill('#ul-sk', sk1); await page.fill('#ul-pass', PASS); await page.click('#ul-go'); await page.waitForSelector('#list .item');
  assert.strictEqual((await stored()).sk, null, 'typing the Secret Key by hand does not store it in strict mode');
  step('biometrics + passphrase: Secret Key no longer stored readable; passphrase + biometric opens; recovery-sheet fallback works');

  await setBio('bio'); assert.strictEqual((await stored()).sk, sk1);
  await page.evaluate(async () => { const v = S.vault; v.bio.lastPass = Date.now() - 15 * 864e5; await Store.putVault(v); });
  await relock(); assert.strictEqual(await page.locator('#ul-bio').count(), 0); assert((await page.textContent('#ul-due')).includes('every 14 days'));
  await page.fill('#ul-pass', PASS); await page.click('#ul-go'); await page.waitForSelector('#list .item');
  await relock(); await page.click('#ul-bio'); await page.waitForSelector('#list .item');
  await setBio('off'); assert.deepStrictEqual(await stored(), { sk: sk1, mode: undefined, hasBox: false, hasSkBox: false });
  step('passphrase demanded after 14 days, then biometrics resume; turning it off restores passphrase-only');

  // an existing passkey can be reused, so a password manager that syncs passkeys does not collect one per device
  const countKeys = async () => { let n = 0; try { const t = await cdp.send('WebAuthn.getCredentials', { authenticatorId: bioAuth }); n = t.credentials.length; } catch (e) { n = -1; } return n; };
  const keysBefore = await countKeys(); assert(keysBefore >= 1, 'earlier setups left passkeys behind: ' + keysBefore);
  await page.click('#settings'); await page.click('#set-bio'); await page.fill('#ask-pass', PASS); await page.click('.modal button[type=submit]');
  await page.check('#bio-m-bio'); await page.check('#bio-existing'); await page.click('#bio-save'); await toastHas('Biometric unlock is on');
  assert.strictEqual(await countKeys(), keysBefore, 'no new passkey was created');
  assert.strictEqual(await page.evaluate(() => S.vault.bio.pick), true);
  // unlocking asks the same way setup did: without naming the passkey
  await page.evaluate(() => { const g = navigator.credentials.get.bind(navigator.credentials); window.__asked = []; navigator.credentials.get = o => { window.__asked.push(!!o.publicKey.allowCredentials); return g(o); }; });
  await relock(); assert.strictEqual(await page.locator('#ul-biopick').count(), 0); await page.click('#ul-bio'); await page.waitForSelector('#list .item'); assert.deepStrictEqual(await page.evaluate(() => window.__asked), [false]);
  // a setup from before this version is put right from the unlock screen, and stays right
  await page.evaluate(async () => { delete S.vault.bio.pick; await Store.putVault(S.vault); window.__asked = []; });
  await relock(); await page.click('#ul-biopick'); await page.click('#ul-bio'); await page.waitForSelector('#list .item'); assert.deepStrictEqual(await page.evaluate(() => [window.__asked, S.vault.bio.pick]), [[false], true]);
  await page.evaluate(() => { window.__asked = []; }); await relock(); await page.click('#ul-bio'); await page.waitForSelector('#list .item'); assert.deepStrictEqual(await page.evaluate(() => window.__asked), [false]);
  await setBio('off');
  step('biometric unlock can be set up with a passkey that already exists, creating no new one, and it unlocks the vault');

  // change passphrase, hint and Secret Key
  const PASS2 = PASS + ' seven';
  // cancelling the warning changes nothing
  await page.click('#settings'); await page.click('#set-pass'); await page.waitForSelector('#warn-ok'); await page.click('#warn-cancel');
  assert.strictEqual(await page.locator('.modal').count(), 0);
  await page.click('#settings'); await page.click('#set-pass'); await page.click('#warn-ok'); await page.fill('#ask-pass', PASS); await page.click('.modal button[type=submit]');
  await page.fill('#np-1', PASS2); await page.fill('#np-2', PASS2); await page.click('.modal button[type=submit]');
  await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('Tick the box'));
  await page.check('#np-ok'); await page.click('.modal button[type=submit]');
  await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('Passphrase changed'));
  await page.click('#settings'); await page.click('#set-hint'); await page.fill('#hint-in', 'shelf plus one'); await page.click('.modal >> text=Save hint');
  await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('Hint saved'));
  await page.click('#settings'); await page.click('#set-newsk'); await page.click('#warn-ok'); await page.fill('#ask-pass', PASS2); await page.click('.modal button[type=submit]'); await page.click('#newsk-go');
  await page.waitForSelector('#newsk-val', {timeout:6000}).catch(async e => { console.log('TOAST:', await page.textContent('#toast'), '| MODAL:', await page.innerText('#modal-root'), '| ERR:', errors); throw e; }); const sk2 = await page.textContent('#newsk-val');
  assert(/^V1-/.test(sk2) && sk2 !== sk1);
  assert(await page.isDisabled('#newsk-done')); await page.keyboard.press('Escape'); assert.strictEqual(await page.locator('#newsk-val').count(), 1, 'new key dialog cannot be dismissed by accident');
  await page.check('#newsk-ok'); await page.click('#newsk-done');
  step('credential changes warn first, can be cancelled, and require confirmation; passphrase, hint and Secret Key changed');

  // export package, check contents, wipe, import, unlock with new credentials
  await page.click('#settings');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#set-export')]);
  const pkgPath = path.join(__dirname, 'shots', 'pkg.json'); await dl.saveAs(pkgPath);
  const pkg = fs.readFileSync(pkgPath, 'utf8');
  for (const n of [TITLE, 'SECRETLINE', 'ACCT-99887766', sk1, sk2, PASS, 'receipt.png']) assert(!pkg.includes(n), 'package leaks ' + n);
  const pj = JSON.parse(pkg); assert.strictEqual(pj.vaults[0].items.length, 5, 'note + 2 files + 2 versions, got ' + pj.vaults[0].items.length);
  await page.click('#settings'); await page.click('#set-delete'); await page.fill('#del-name', 'Personal'); await page.click('.modal button[type=submit]');
  await page.waitForSelector('#new-vault'); assert.strictEqual(await page.locator('[data-open]').count(), 0);
  await page.setInputFiles('#import-file', pkgPath); await page.waitForSelector('[data-open]');
  assert((await page.textContent('.vault')).includes('Needs its Secret Key'));
  await page.click('[data-open]'); assert((await page.textContent('#ul-hint')).includes('shelf plus one'));
  await page.fill('#ul-sk', sk1); await page.fill('#ul-pass', PASS2); await page.click('#ul-go');
  await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('do not open'));
  await page.fill('#ul-sk', sk2.toLowerCase().replace(/-/g, ' ')); await page.fill('#ul-pass', PASS2); await page.click('#ul-go');
  await page.waitForSelector('#list .item'); await page.click('#list .item');
  // a saved note opens for reading: nothing on it can be typed into, and the sensitive value stays hidden until asked for
  assert.strictEqual(await page.textContent('#rd-title'), TITLE); assert.strictEqual(await page.locator('#editor input:not([type=checkbox]), #editor textarea').count(), 0);
  assert((await page.textContent('#rd-meta')).includes('Home/Bills')); assert(!(await page.textContent('#editor')).includes('ACCT-99887766'));
  await page.click('#rd-fields button:has-text("Show")'); assert.strictEqual(await page.textContent('#rv-0'), 'ACCT-99887766'); assert.strictEqual(await page.locator('#rd-atts .arow').count(), 2); assert.strictEqual(await page.locator('#editor button:has-text("Remove")').count(), 0);
  await shot('6-read');
  // Edit, change, Done: saved, and back to reading
  assert.strictEqual(await page.textContent('#ed-mode'), 'Edit'); await page.click('#ed-mode'); assert.strictEqual(await page.textContent('#ed-mode'), 'Done');
  await page.fill('#ed-title', 'Typed then Done'); await page.click('#ed-mode'); await page.waitForFunction(() => document.querySelector('#rd-title')?.textContent === 'Typed then Done');
  assert(await page.evaluate(() => [...S.notes.values()].some(n => n.title === 'Typed then Done'))); await page.click('#ed-mode'); await page.fill('#ed-title', TITLE); await page.click('#ed-mode'); await page.waitForSelector('#rd-title');
  // a new note starts in editing; Done with nothing typed keeps nothing
  const count = await page.evaluate(() => S.notes.size); if (await page.isVisible('#ed-back')) await page.click('#ed-back'); await page.click('#new-note'); assert.strictEqual(await page.textContent('#ed-mode'), 'Done'); await page.click('#ed-mode'); await page.waitForFunction(() => !E.note); assert.strictEqual(await page.evaluate(() => S.notes.size), count);
  await page.click('#list .item'); await page.click('#ed-mode');
  assert.strictEqual(await page.inputValue('#ed-title'), TITLE);
  assert.strictEqual(await page.inputValue('#fv-0'), 'ACCT-99887766');
  assert.strictEqual(await page.locator('#ed-atts .arow').count(), 2);
  await page.click('#ed-history'); await page.waitForSelector('#hist-restore'); await page.click('.modal >> text=Close');
  step('package holds no plaintext or keys; delete vault, import, old Secret Key refused, new one opens with files and history');

  // survives a reload
  await page.reload(); await page.waitForSelector('[data-open]'); await page.click('[data-open]');
  assert.strictEqual(await page.locator('#ul-sk').count(), 0, 'Secret Key remembered on device');
  await page.fill('#ul-pass', PASS2); await page.click('#ul-go'); await page.waitForSelector('#list .item');
  step('data survives a reload; Secret Key remembered on the device');

  // permanent delete removes everything for that note
  await page.click('#list .item'); await page.click('#ed-trash'); await page.click('#nav >> text=Trash'); await page.click('#list .item');
  await page.click('#ed-purge'); await page.click('.modal .btn.danger');
  await page.waitForFunction(() => document.querySelector('#list .empty'));
  const left = await page.evaluate(async () => { const db = await new Promise(r => { const q = indexedDB.open('vaultnotes'); q.onsuccess = () => r(q.result); }); return new Promise(r => { const q = db.transaction('items').objectStore('items').getAll(); q.onsuccess = () => r(q.result.map(i => i.type + (i.ct ? '+content' : ''))); }); });
  assert(left.length >= 3 && left.every(t => t === 'tomb'), 'only content-free deletion markers remain after purge: ' + left);
  step('permanent delete removes the note, its files and its history');

  // desktop layout
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.click('#nav >> text=All notes'); await page.click('#new-note'); await page.fill('#ed-title', 'Passport renewal'); await page.fill('#ed-body', '- [ ] photos\n- [ ] form'); await page.fill('#ed-folder', 'Travel'); await saved();
  await shot('9-desktop');

  // a vault made with the older PBKDF2 protection still opens and can be upgraded in place
  await page.click('#lock'); await page.waitForSelector('#new-vault');
  const oldId = await page.evaluate(async () => { VN.setArgon2(null); const r = await VN.createVault('Old style', 'older vault passphrase words here'); r.vault.hint = '';
    const id = VN.uuid(); await Store.putVault(r.vault); await Store.put({ id, vaultId: r.vault.id, type: 'note', ref: '', ...(await VN.sealJSON(r.session, id, 'note', { id, title: 'Kept through upgrade', body: '', folder: '', tags: [], fields: [], atts: [], created: 1, updated: 1, trashedAt: null })) });
    return r.vault.header.kdf.alg + '|' + r.vault.id; });
  assert(oldId.startsWith('PBKDF2-SHA512+HKDF|'));
  await page.reload(); await page.waitForSelector('#new-vault'); const oid = oldId.split('|')[1];
  await page.click('[data-open="' + oid + '"]'); await page.fill('#ul-pass', 'older vault passphrase words here'); await page.click('#ul-go'); await page.waitForSelector('#list .item');
  await page.click('#settings'); assert((await page.textContent('#set-about')).includes('PBKDF2')); await page.click('#set-kdf'); await page.click('#warn-ok');
  await page.fill('#ask-pass', 'older vault passphrase words here'); await page.click('.modal button[type=submit]');
  await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('Upgraded to Argon2id'));
  await page.click('#lock'); await page.click('[data-open="' + oid + '"]'); await page.fill('#ul-pass', 'older vault passphrase words here'); await page.click('#ul-go'); await page.waitForSelector('#list .item');
  assert.strictEqual(await page.textContent('#list .item .t'), 'Kept through upgrade');
  await page.click('#settings'); assert((await page.textContent('#set-about')).includes('Argon2id (64 MiB, 3 passes)')); assert.strictEqual(await page.locator('#set-kdf').count(), 0);
  step('PBKDF2 vault opens, upgrades to Argon2id in place, reopens with the same passphrase and notes');

  // regression: settings changed in the same session a vault was created must survive a lock
  await page.keyboard.press('Escape');
  await page.click('#lock'); await page.waitForSelector('#new-vault'); await page.click('#new-vault');
  const FP = 'fresh vault passphrase with seven words';
  await page.fill('#cv-name', 'Fresh'); await page.fill('#cv-pass', FP); await page.fill('#cv-pass2', FP); await page.click('#cv-go');
  await page.waitForSelector('#rc-sk'); await page.check('#rc-chk'); await page.click('#rc-go'); await page.waitForSelector('#new-note');
  const fid = await page.evaluate(() => S.vault.id);
  await page.click('#settings'); await page.click('#set-hint'); await page.fill('#hint-in', 'set straight after creating'); await page.click('.modal >> text=Save hint');
  await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('Hint saved'));
  await page.click('#settings'); await page.click('#set-bio'); await page.fill('#ask-pass', FP); await page.click('.modal button[type=submit]');
  await page.check('#bio-m-bio'); await page.click('#bio-save');
  await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('Biometric unlock is on'));
  await page.click('#lock'); await page.waitForSelector('[data-open="' + fid + '"]');
  assert((await page.textContent('.vault:has([data-open="' + fid + '"])')).includes('Biometrics'), 'picker shows biometric unlock for the new vault');
  await page.click('[data-open="' + fid + '"]'); await page.waitForSelector('#ul-bio'); assert.strictEqual(await page.locator('#ul-pass').count(), 0);
  await page.click('#ul-bio'); await page.waitForSelector('#new-note');
  await page.click('#lock'); await page.click('[data-open="' + fid + '"]'); await page.click('#ul-usepass'); assert((await page.textContent('#ul-hint')).includes('set straight after creating'));
  await page.fill('#ul-pass', FP); await page.click('#ul-go'); await page.waitForSelector('#new-note');
  step('biometrics and hint set right after creating a vault are still in force after locking');

  // delete a vault from the first screen, without unlocking it
  await page.click('#lock'); await page.waitForSelector('[data-remove="' + fid + '"]');
  const before = await page.locator('[data-open]').count();
  await page.click('[data-remove="' + fid + '"]'); assert((await page.textContent('#del-backup')).includes('No backup package'));
  await page.fill('#del-name', 'wrong name'); await page.click('#del-go');
  await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('did not match'));
  assert.strictEqual(await page.locator('[data-open]').count(), before, 'wrong name deletes nothing');
  await page.click('[data-remove="' + fid + '"]'); await page.fill('#del-name', 'Fresh'); await page.click('#del-go');
  await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('was deleted from this device'));
  assert.strictEqual(await page.locator('[data-open]').count(), before - 1);
  assert.strictEqual(await page.evaluate(async id => (await Store.allItems(id)).length + (await Store.vaults()).filter(v => v.id === id).length, fid), 0, 'vault record and items are gone');
  await page.setViewportSize({ width: 390, height: 800 }); await shot('10-picker');
  step('a vault can be deleted from the first screen after typing its name; a wrong name deletes nothing');

  assert.deepStrictEqual(errors, [], 'console errors: ' + errors.join(' | '));
  console.log('ALL E2E CHECKS PASSED');
  await browser.close(); server.close();
})().catch(e => { console.error('E2E FAIL:', e.message || e); process.exit(1); });
