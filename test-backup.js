// Automatic backup file. The real folder chooser cannot be driven by a test, so the "chosen folder"
// is a private browser folder that behaves the same way for reading and writing files.
const { chromium } = require('/opt/npm-tools/node_modules/playwright');
const assert = require('assert');
const fs = require('fs'), path = require('path'), http = require('http');
const PASS = 'lamp river cactus violin orbit mango';

(async () => {
  const html = fs.readFileSync(path.join(__dirname, 'index.html'));
  const server = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(html); }).listen(0);
  const url = 'http://localhost:' + server.address().port + '/';
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 850 } });
  await ctx.addInitScript(() => { window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('My Backups', { create: true }); });
  const page = await ctx.newPage(); const errors = [];
  page.on('pageerror', e => errors.push(String(e))); page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  const toast = t => page.waitForFunction(x => document.querySelector('#toast').textContent.includes(x), t);
  const saved = () => page.waitForFunction(() => document.querySelector('#ed-status')?.textContent === 'Saved and encrypted');
  const filesOnce = () => page.evaluate(async () => { const d = await (await navigator.storage.getDirectory()).getDirectoryHandle('My Backups', { create: true }); const out = {}; for await (const [name, h] of d.entries()) out[name] = await (await h.getFile()).text(); return out; });
  // a file can be mid-replacement at the instant it is read; just look again
  const files = async () => { for (let i = 0; ; i++) { try { return await filesOnce(); } catch (e) { if (i > 20) throw e; await new Promise(r => setTimeout(r, 150)); } } };
  const step = s => console.log('ok  ', s);
  const NAME = 'vault-notes-home-papers-backup.json', sleep = ms => new Promise(r => setTimeout(r, ms));
  const until = async (fn, ms = 25000) => { const t = Date.now(); for (;;) { if (await fn()) return; if (Date.now() - t > ms) throw new Error('timed out waiting for the backup'); await sleep(300); } };
  const idle = () => page.evaluate(() => S.backupDirty === false && !S.backingUp);

  await page.goto(url); await page.waitForSelector('#new-vault');
  await page.click('#new-vault'); await page.fill('#cv-name', 'Home Papers'); await page.fill('#cv-pass', PASS); await page.fill('#cv-pass2', PASS); await page.click('#cv-go');
  await page.waitForSelector('#rc-sk'); const sk = await page.textContent('#rc-sk'); await page.check('#rc-chk'); await page.click('#rc-go'); await page.waitForSelector('#new-note');
  await page.click('#new-note'); await page.fill('#ed-title', 'Boiler ZEBRAQUARTZ'); await page.fill('#ed-body', 'SECRETLINE one'); await saved();

  // choose a folder: a backup file appears at once
  await page.click('#settings'); assert((await page.textContent('#set-abstate')).includes('Keep a backup file up to date')); await page.click('#set-abdir');
  await toast('Backup file written to "My Backups"');
  let f = await files(); assert.deepStrictEqual(Object.keys(f), ['vault-notes-home-papers-backup.json']);
  const text = f['vault-notes-home-papers-backup.json'];
  for (const n of ['ZEBRAQUARTZ', 'SECRETLINE', sk, PASS]) assert(!text.includes(n), 'backup file leaks ' + n);
  const pkg = JSON.parse(text); assert.strictEqual(pkg.format, 'vaultnotes-package'); assert.strictEqual(pkg.vaults[0].items.length, 1);
  step('choosing a folder writes an ordinary encrypted backup package straight away');

  // an edit is picked up by itself a few seconds later
  await page.fill('#ed-body', 'SECRETLINE two, edited'); await saved();
  assert.strictEqual(await page.evaluate(() => S.backupDirty), true);
  await until(async () => (await files())[NAME] !== text && await idle());
  step('a change reaches the backup file without pressing anything');

  // the file restores into a browser that has nothing
  f = await files();
  const ctx2 = await browser.newContext({ viewport: { width: 1200, height: 850 } }), p2 = await ctx2.newPage();
  await p2.goto(url); await p2.waitForSelector('#new-vault');
  await p2.setInputFiles('#import-file', { name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(f['vault-notes-home-papers-backup.json']) });
  await p2.waitForSelector('[data-open]'); await p2.click('[data-open]'); await p2.fill('#ul-sk', sk); await p2.fill('#ul-pass', PASS); await p2.click('#ul-go');
  await p2.waitForSelector('#list .item'); await p2.click('#list .item'); await p2.click('#ed-mode'); await p2.waitForSelector('#ed-body');
  assert.strictEqual(await p2.inputValue('#ed-body'), 'SECRETLINE two, edited');
  assert.strictEqual(await p2.inputValue('#ed-title'), 'Boiler ZEBRAQUARTZ'); await ctx2.close();
  step('the backup file imports on another browser and opens with the note\'s latest text');

  // next day: yesterday's file is kept as the previous copy; never more than two files
  const day1 = (await files())[NAME];
  await page.evaluate(async () => { S.vault.autoBackup.day = '2000-01-01'; await Store.putVault(S.vault); });
  await page.fill('#ed-body', 'day two text'); await saved();
  await until(async () => Object.keys(await files()).length === 2 && await idle());
  f = await files(); assert.deepStrictEqual(Object.keys(f).sort(), [NAME.replace('.json', '-previous.json'), NAME]);
  assert.strictEqual(f[NAME.replace('.json', '-previous.json')], day1, 'the previous copy is exactly the earlier file'); assert.notStrictEqual(f[NAME], day1);
  await page.fill('#ed-body', 'day two, second edit'); await saved(); await until(async () => (await files())[NAME] !== f[NAME] && await idle());
  assert.strictEqual((await files())[NAME.replace('.json', '-previous.json')], day1, 'later writes the same day leave the previous copy alone');
  step('the first write of a new day keeps the earlier file as a "previous" copy, two files in total');

  // survives lock and reload: the folder is remembered and locking leaves the file current
  await page.fill('#ed-title', 'Boiler, renamed just before locking'); await saved();
  const lastBefore = await page.evaluate(() => S.vault.autoBackup.last); assert.strictEqual(await page.evaluate(() => S.backupDirty), true);
  await page.click('#lock'); await page.waitForSelector('[data-open]');
  assert((await page.evaluate(async () => (await Store.vaults())[0].autoBackup.last)) > lastBefore, 'locking wrote the backup');
  await page.reload(); await page.waitForSelector('[data-open]'); assert((await page.textContent('.vault')).includes('Backed up today'));
  await page.click('[data-open]'); await page.fill('#ul-pass', PASS); await page.click('#ul-go'); await page.waitForSelector('#list .item');
  await until(idle); assert(await page.isHidden('#backup-btn'));
  await page.click('#settings'); assert(/"vault-notes-home-papers-backup\.json" in the folder "My Backups"\. Last written/.test(await page.textContent('#set-abstate'))); await page.keyboard.press('Escape');
  const lastAfterUnlock = await page.evaluate(() => S.vault.autoBackup.last);
  await page.click('#list .item'); await page.click('#ed-mode'); await page.fill('#ed-body', 'after reload'); await saved();
  await until(async () => (await page.evaluate(() => S.vault.autoBackup.last)) > lastAfterUnlock && await idle());
  step('locking writes the latest state first; after a reload the folder is remembered and backups continue');

  // the browser withdrawing permission shows a button, and one click resumes
  await page.evaluate(() => { let allowed = false; FileSystemDirectoryHandle.prototype.queryPermission = async () => allowed ? 'granted' : 'prompt'; FileSystemDirectoryHandle.prototype.requestPermission = async () => { allowed = true; return 'granted'; }; });
  await page.fill('#ed-body', 'typed while permission was withdrawn'); await saved();
  await page.waitForSelector('#backup-btn:not([hidden])', { timeout: 20000 }); assert.strictEqual(await page.textContent('#backup-btn'), 'Resume backup');
  await page.click('#backup-btn'); await toast('Backup file is up to date'); assert(await page.isHidden('#backup-btn'));
  step('if the browser asks for permission again, a "Resume backup" button appears and one click continues');

  // with nothing changed the file is left alone, however often a backup is asked for; a real change is written
  const stamp = () => page.evaluate(async () => (await (await S.vault.autoBackup.dir.getFileHandle(S.vault.autoBackup.file)).getFile()).lastModified);
  const s1 = await stamp(); await new Promise(r => setTimeout(r, 1100));
  assert.deepStrictEqual(await page.evaluate(async () => { const out = []; for (let i = 0; i < 4; i++) { S.backupDirty = true; out.push(await runBackup(false)); } return out; }), [true, true, true, true]);
  assert.strictEqual(await stamp(), s1, 'an unchanged vault does not rewrite its backup file');
  await page.fill('#ed-body', 'a real change after the quiet spell'); await saved(); await page.evaluate(async () => { S.backupDirty = true; await runBackup(false); });
  assert((await stamp()) > s1, 'a changed vault does');
  step('the backup file is only rewritten when the vault has actually changed');

  // turning it off stops writing and leaves the files alone
  await page.click('#settings'); await page.click('#set-aboff'); await toast('turned off');
  const before = await files(); await page.fill('#ed-body', 'not backed up automatically any more'); await saved(); await new Promise(r => setTimeout(r, 10000));
  assert.deepStrictEqual(await files(), before);
  step('turning it off stops the writes and keeps the existing files');

  assert.deepStrictEqual(errors, [], 'console errors: ' + errors.join(' | '));
  console.log('ALL BACKUP CHECKS PASSED');
  await browser.close(); server.close();
})().catch(e => { console.error('BACKUP TEST FAIL:', (e.message || e).toString().split('\n').slice(0, 12).join('\n')); process.exit(1); });
