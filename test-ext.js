// Loads the built extension into Chrome and exercises it from its own pages.
// The toolbar button itself cannot be clicked here, so the popup page is opened directly at popup size.
const { chromium } = require('/opt/npm-tools/node_modules/playwright');
const assert = require('assert');
const path = require('path'), os = require('os'), fs = require('fs');
const PASS = 'lamp river cactus violin orbit mango';

(async () => {
  const ext = path.join(__dirname, 'extension');
  const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), 'vn-ext-')), {
    executablePath: '/usr/bin/google-chrome', headless: false,
    args: ['--headless=new', '--no-sandbox', '--disable-extensions-except=' + ext, '--load-extension=' + ext] });
  let [sw] = ctx.serviceWorkers(); if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 20000 });
  const id = new URL(sw.url()).host, base = 'chrome-extension://' + id + '/';
  const errors = [];
  const open = async (file, w, h) => {
    const page = await ctx.newPage(); await page.setViewportSize({ width: w, height: h });
    page.on('pageerror', e => errors.push(String(e))); page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    await page.goto(base + file); await page.waitForSelector('#new-vault, #new-note');
    return page;
  };
  const step = s => console.log('ok  ', s);
  const man = JSON.parse(fs.readFileSync(path.join(ext, 'manifest.json'), 'utf8'));
  assert.deepStrictEqual(man.permissions, ['storage', 'alarms']); assert(!JSON.stringify(man).includes('<all_urls>') && !JSON.stringify(man.host_permissions).includes('*://*'));

  // popup: create a vault and a note; Argon2id must work under the extension's stricter rules
  let pop = await open('popup.html', 400, 600);
  assert((await pop.textContent('body')).includes('v' + man.version));
  assert((await pop.textContent('#kdf-note')).includes('Argon2id'), 'WebAssembly allowed in the extension');
  await pop.click('#new-vault'); await pop.fill('#cv-name', 'Work'); await pop.fill('#cv-pass', PASS); await pop.fill('#cv-pass2', PASS); await pop.click('#cv-go');
  await pop.waitForSelector('#rc-sk'); await pop.check('#rc-chk'); await pop.click('#rc-go'); await pop.waitForSelector('#new-note');
  assert.strictEqual(await pop.evaluate(() => S.vault.header.kdf.alg), 'Argon2id+HKDF');
  await pop.click('#new-note'); await pop.fill('#ed-title', 'Quick thought'); await pop.fill('#ed-body', 'typed in the popup');
  await pop.waitForFunction(() => document.querySelector('#ed-status')?.textContent === 'Saved and encrypted');
  const fits = await pop.evaluate(() => document.documentElement.scrollWidth <= 400 && getComputedStyle(document.body).width === '400px');
  assert(fits, 'popup layout fits 400px without sideways scrolling');
  await pop.screenshot({ path: path.join(__dirname, 'shots', 'ext-popup.png') });
  step('popup creates a vault with Argon2id and saves a note; layout fits the popup');

  // closing and reopening the popup: still unlocked, note there, no passphrase asked
  await pop.close(); pop = await open('popup.html', 400, 600);
  await pop.waitForSelector('#list .item'); assert.strictEqual(await pop.textContent('#list .item .t'), 'Quick thought');
  const kept = await pop.evaluate(async () => { const { vn } = await chrome.storage.session.get('vn'); const local = await chrome.storage.local.get(null); return { has: !!vn, mins: Math.round((vn.until - Date.now()) / 60000), onDisk: JSON.stringify(local) }; });
  assert(kept.has && kept.mins >= 4 && kept.mins <= 5); assert.strictEqual(kept.onDisk, '{}', 'nothing about the unlocked vault is written to disk storage');
  step('reopening the popup finds the vault still unlocked; the key is held in memory-only storage');

  // the full view in a tab sees the same vault, also unlocked
  const tab = await open('app.html', 1200, 800);
  await tab.waitForSelector('#list .item'); assert.strictEqual(await tab.locator('#full-view').count(), 0);
  await tab.click('#new-note'); await tab.fill('#ed-title', 'Written in the tab'); await tab.fill('#ed-body', 'longer writing');
  await tab.waitForFunction(() => document.querySelector('#ed-status')?.textContent === 'Saved and encrypted');
  await pop.close(); pop = await open('popup.html', 400, 600); await pop.waitForSelector('#list .item');
  assert.deepStrictEqual((await pop.$$eval('#list .item .t', e => e.map(x => x.textContent))).sort(), ['Quick thought', 'Written in the tab']);
  step('the tab view and the popup share the same vault');

  // things that would close the popup are sent to the full view instead
  const before = ctx.pages().length;
  await pop.click('#settings'); await pop.click('#set-dbxon'); await pop.waitForFunction(() => document.querySelector('#toast').textContent.includes('opens in the full view'));
  await ctx.waitForEvent('page', { timeout: 8000 }).catch(() => {}); assert(ctx.pages().length > before, 'a tab was opened');
  await pop.click('#settings'); await pop.click('#set-bio'); assert((await pop.textContent('#bio-why')).includes('not available in the browser extension'));
  await pop.click('.modal .btn.primary');
  step('Dropbox sign-in moves to a tab; biometric setup explains it is not available in the extension');

  // Lock really locks: storage cleared, next open asks for the passphrase
  await pop.click('#lock'); await pop.waitForSelector('[data-open]');
  assert.strictEqual(await pop.evaluate(async () => Object.keys(await chrome.storage.session.get('vn')).length), 0);
  await pop.close(); pop = await open('popup.html', 400, 600); await pop.waitForSelector('[data-open]'); assert.strictEqual(await pop.locator('#new-note').count(), 0);
  await pop.click('[data-open]'); await pop.fill('#ul-pass', 'wrong wrong wrong'); await pop.click('#ul-go'); await pop.waitForFunction(() => document.querySelector('#toast').textContent.includes('do not open'));
  await pop.fill('#ul-pass', PASS); await pop.click('#ul-go'); await pop.waitForSelector('#list .item');
  step('Lock clears the kept key; the next opening needs the passphrase');

  // an expired auto-lock time is honoured on the next opening, and by the background alarm
  await pop.evaluate(async () => { const { vn } = await chrome.storage.session.get('vn'); vn.until = Date.now() - 1000; await chrome.storage.session.set({ vn }); });
  await pop.close(); pop = await open('popup.html', 400, 600); await pop.waitForSelector('[data-open]'); assert.strictEqual(await pop.locator('#new-note').count(), 0);
  assert.strictEqual(await pop.evaluate(async () => Object.keys(await chrome.storage.session.get('vn')).length), 0);
  await pop.click('[data-open]'); await pop.fill('#ul-pass', PASS); await pop.click('#ul-go'); await pop.waitForSelector('#list .item');
  await pop.evaluate(async () => { const { vn } = await chrome.storage.session.get('vn'); vn.until = Date.now() + 300; await chrome.storage.session.set({ vn }); await chrome.alarms.create('vn-lock', { when: Date.now() + 600 }); });
  await pop.waitForFunction(async () => Object.keys(await chrome.storage.session.get('vn')).length === 0, null, { timeout: 60000, polling: 1000 });
  step('once the auto-lock time has passed the kept key is discarded, even with the popup closed');

  // stored data is ciphertext, same as the web app
  const leak = await pop.evaluate(async () => { const items = await Store.allItems(S.vault ? S.vault.id : (await Store.vaults())[0].id); return items.map(i => Array.from(i.ct || []).map(c => String.fromCharCode(c)).join('')).join('|'); });
  assert(!leak.includes('Quick thought') && !leak.includes('typed in the popup'));
  assert.deepStrictEqual(errors, [], 'console errors (includes any content-security-policy violation): ' + errors.join(' | '));
  console.log('ALL EXTENSION CHECKS PASSED');
  await ctx.close();
})().catch(e => { console.error('EXT TEST FAIL:', (e.message || e).toString().split('\n').slice(0, 12).join('\n')); process.exit(1); });
