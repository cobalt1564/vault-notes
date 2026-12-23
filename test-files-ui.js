// The Files tab in real browsers: encrypt, open, and send directly between two "devices".
// Folder and save choosers cannot be driven by a test, so a private browser folder stands in for the chosen location.
const { chromium } = require('/opt/npm-tools/node_modules/playwright');
const assert = require('assert');
const fs = require('fs'), path = require('path'), http = require('http'), os = require('os');
const PASS = 'lamp river cactus violin orbit mango';
const bytes = (n, seed) => { const b = Buffer.alloc(n); let x = seed >>> 0 || 1; for (let i = 0; i < n; i++) { x = (x * 1664525 + 1013904223) >>> 0; b[i] = x >>> 24; } return b; };

(async () => {
  const html = fs.readFileSync(path.join(__dirname, 'index.html'));
  const server = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(html); }).listen(0);
  const url = 'http://localhost:' + server.address().port + '/';
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox', '--disable-features=WebRtcHideLocalIpsWithMdns', '--allow-loopback-in-peer-connection'] });
  const errors = [];
  const device = async (label, disk) => {
    const ctx = await browser.newContext({ viewport: { width: 1100, height: 950 }, acceptDownloads: true });
    await ctx.addInitScript(disk ? () => {
      const root = () => navigator.storage.getDirectory();
      window.showSaveFilePicker = async o => (await (await root()).getDirectoryHandle('saved', { create: true })).getFileHandle(o.suggestedName, { create: true });
      window.showDirectoryPicker = async () => (await root()).getDirectoryHandle('dest', { create: true });
    } : () => { delete window.showSaveFilePicker; delete window.showDirectoryPicker; });
    const page = await ctx.newPage();
    page.on('pageerror', e => errors.push(label + ': ' + e)); page.on('console', m => { if (m.type() === 'error') errors.push(label + ': ' + m.text()); });
    await page.goto(url); await page.waitForSelector('#new-vault'); await page.click('#tab-files'); await page.waitForSelector('#f-drop');
    const d = { page, label, tab: async t => { await page.click('#tab-' + t); await page.waitForFunction(x => document.querySelector('#tab-' + x).getAttribute('aria-selected') === 'true', t); },
      has: t => page.waitForFunction(x => (document.querySelector('#f-result')?.textContent || '').includes(x), t, { timeout: 90000 }),
      toast: t => page.waitForFunction(x => document.querySelector('#toast').textContent.includes(x), t),
      result: async () => { await page.waitForSelector('#f-result', { timeout: 90000 }); return page.textContent('#f-result'); },
      // every file under one of the stand-in folders, as { path: base64 }
      disk: dir => page.evaluate(async dir => {
        const out = {}, walk = async (h, pre) => { for await (const [name, c] of h.entries()) { if (c.kind === 'directory') await walk(c, pre + name + '/'); else { const b = new Uint8Array(await (await c.getFile()).arrayBuffer()); let s = ''; for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode.apply(null, b.subarray(i, i + 32768)); out[pre + name] = btoa(s); } } };
        try { await walk(await (await navigator.storage.getDirectory()).getDirectoryHandle(dir), ''); } catch (e) {}
        return out;
      }, dir),
      wipe: dir => page.evaluate(async dir => { try { await (await navigator.storage.getDirectory()).removeEntry(dir, { recursive: true }); } catch (e) { if (e.name !== 'NotFoundError') throw e; } }, dir),
      setPass: async (compress = true) => { await page.fill('#fp-1', PASS); await page.fill('#fp-2', PASS); if (!compress) await page.uncheck('#fp-z'); await page.click('#fp-go'); } };
    return d;
  };
  const step = s => console.log('ok  ', s);
  const text = Buffer.from('Hello SECRETLINE. '.repeat(3000)), big = bytes(5 * 1024 * 1024 + 321, 11), small = bytes(40000, 5);
  const F1 = { name: 'letter ZEBRAQUARTZ.txt', mimeType: 'text/plain', buffer: text }, F2 = { name: 'scan.bin', mimeType: 'application/octet-stream', buffer: big };
  const b64 = b => b.toString('base64');

  // ---------- encrypt and open, writing straight to disk ----------
  const A = await device('A', true);
  assert.strictEqual(await A.page.locator('[data-open]').count(), 0, 'no vault is needed for the Files tab');
  assert(await A.page.isDisabled('#f-encrypt'));
  await A.page.setInputFiles('#f-add', [F1, F2]); assert((await A.page.textContent('#f-count')).startsWith('2 files'));
  await A.page.click('#f-encrypt'); await A.page.fill('#fp-1', 'short'); await A.page.fill('#fp-2', 'short'); await A.page.click('#fp-go'); await A.page.waitForSelector('#weak-note:not([hidden])'); assert.strictEqual(await A.page.textContent('#fp-go'), 'Use it anyway'); await A.page.fill('#fp-1', 'shorter'); assert.strictEqual(await A.page.textContent('#fp-go'), 'Continue', 'editing withdraws the go-ahead');
  await A.setPass(); await A.has('Encrypted 2 files');
  let saved = await A.disk('saved'); const arcName = Object.keys(saved)[0];
  assert(/^files-\d{4}-\d\d-\d\d\.vnfiles$/.test(arcName)); const arc = Buffer.from(saved[arcName], 'base64');
  for (const n of ['SECRETLINE', 'ZEBRAQUARTZ', 'letter', 'scan.bin']) assert(!arc.includes(n), 'encrypted file leaks ' + n);
  assert(arc.length < text.length + big.length, 'text was compressed'); assert.strictEqual(await A.page.locator('#f-list').count(), 0, 'selection cleared after encrypting');
  step('encrypting two files (one 5 MB) writes a single file with names and contents hidden');

  await A.page.setInputFiles('#f-open', { name: arcName, mimeType: 'application/octet-stream', buffer: arc });
  await A.page.fill('#ask-pass', 'wrong wrong wrong'); await A.page.click('.modal button[type=submit]'); await A.toast('Wrong passphrase');
  assert.deepStrictEqual(await A.disk('dest'), {}, 'a wrong passphrase writes nothing');
  await A.page.setInputFiles('#f-open', { name: arcName, mimeType: 'application/octet-stream', buffer: arc });
  await A.page.fill('#ask-pass', PASS); await A.page.click('.modal button[type=submit]'); await A.has('Decrypted 2 files');
  let dest = await A.disk('dest'); assert.strictEqual(dest[F1.name], b64(text)); assert.strictEqual(dest[F2.name], b64(big));
  const cut = arc.subarray(0, arc.length - 200000);
  await A.wipe('dest'); await A.page.setInputFiles('#f-open', { name: 'cut.vnfiles', mimeType: 'application/octet-stream', buffer: cut });
  await A.page.fill('#ask-pass', PASS); await A.page.click('.modal button[type=submit]'); await A.toast('incomplete');
  await A.has('1 file was fully extracted');
  dest = await A.disk('dest'); assert.deepStrictEqual(Object.keys(dest), [F1.name], 'the complete file is kept; the half-written one is removed'); assert.strictEqual(dest[F1.name], b64(text));
  step('opening needs the right passphrase, restores both files exactly, and a cut-short file leaves no half-written output');

  // a folder keeps its structure
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vnf-')); fs.mkdirSync(path.join(tmp, 'Tax 2026', 'receipts'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'Tax 2026', 'summary.txt'), text); fs.writeFileSync(path.join(tmp, 'Tax 2026', 'receipts', 'r1.bin'), small);
  await A.wipe('dest'); await A.wipe('saved');
  await A.page.setInputFiles('#f-adddir', path.join(tmp, 'Tax 2026')); await A.page.waitForSelector('#f-list');
  const listed = await A.page.$$eval('#f-list .n', e => e.map(x => x.textContent).sort());
  assert.deepStrictEqual(listed, ['Tax 2026/receipts/r1.bin', 'Tax 2026/summary.txt']);
  await A.page.click('#f-encrypt'); await A.setPass(false); await A.has('Encrypted 2 files');
  saved = await A.disk('saved'); const arc2 = Buffer.from(Object.values(saved)[0], 'base64');
  await A.page.setInputFiles('#f-open', { name: 'x.vnfiles', mimeType: 'application/octet-stream', buffer: arc2 });
  await A.page.fill('#ask-pass', PASS); await A.page.click('.modal button[type=submit]'); await A.has('Decrypted 2 files');
  dest = await A.disk('dest'); assert.deepStrictEqual(Object.keys(dest).sort(), ['Tax 2026/receipts/r1.bin', 'Tax 2026/summary.txt']); assert.strictEqual(dest['Tax 2026/receipts/r1.bin'], b64(small));
  step('a folder is encrypted and restored with its subfolders');

  // ---------- standard zips ----------
  const zipTo = async (fmt, files, pass) => {
    await A.wipe('saved'); await A.wipe('dest'); await A.page.setInputFiles('#f-add', files); await A.page.click('#f-encrypt'); await A.page.selectOption('#fo-format', fmt);
    if (pass) { await A.page.fill('#fp-1', pass); await A.page.fill('#fp-2', pass); } await A.page.click('#fp-go');
  };
  const savedZip = async () => { const s = await A.disk('saved'); const n = Object.keys(s)[0]; return { name: n, buf: Buffer.from(s[n], 'base64') }; };
  const openIt = async (z, pass) => { await A.page.setInputFiles('#f-open', { name: z.name, mimeType: 'application/zip', buffer: z.buf }); if (pass) { await A.page.fill('#ask-pass', pass); await A.page.click('.modal button[type=submit]'); } else await A.page.click('.modal .btn.primary'); };
  const bothBack = async () => { const d = await A.disk('dest'); assert.strictEqual(d[F1.name], b64(text)); assert.strictEqual(d[F2.name], b64(big)); };
  await zipTo('zip', [F1, F2], 'correct horse battery staple'); await A.page.waitForFunction(() => document.querySelector('#weak-note').textContent.includes('Zip guards a password far less well'));
  await A.page.fill('#fp-1', PASS); await A.page.fill('#fp-2', PASS); await A.page.click('#fp-go'); await A.has('into the zip');
  let z = await savedZip(); assert(z.name.endsWith('.zip') && z.buf.subarray(0, 2).toString() === 'PK'); assert(!z.buf.includes('SECRETLINE')); assert(z.buf.includes('ZEBRAQUARTZ'), 'ordinary encrypted zip shows names');
  await openIt(z, 'wrong wrong wrong'); await A.toast('Wrong passphrase'); assert.deepStrictEqual(await A.disk('dest'), {});
  await openIt(z, PASS); await A.has('Extracted 2 files'); await bothBack();
  await zipTo('zip-hide', [F1, F2], PASS); await A.has('contents.zip');
  z = await savedZip(); for (const n of ['SECRETLINE', 'ZEBRAQUARTZ', 'letter', 'scan.bin']) assert(!z.buf.includes(n), 'names-hidden zip leaks ' + n);
  await openIt(z, PASS); await A.has('Extracted 2 files'); await bothBack();
  await zipTo('zip-plain', [F1, F2]); await A.has('It is not encrypted');
  z = await savedZip(); assert(await A.page.evaluate(() => true)); await openIt(z, null); await A.has('Extracted 2 files'); await bothBack();
  await A.page.setInputFiles('#f-open', { name: 'holiday.jpg', mimeType: 'image/jpeg', buffer: small }); await A.toast('neither a Vault Notes encrypted file nor a zip');
  const plainZip = z.buf;
  step('zips in three forms (encrypted, encrypted with names hidden, plain) are made and opened; a weak zip passphrase is refused');

  // ---------- the same on a browser that cannot write to disk directly ----------
  const M = await device('M', false);
  await M.page.setInputFiles('#f-add', [F1]); await M.page.click('#f-encrypt');
  const [dl] = await Promise.all([M.page.waitForEvent('download'), M.setPass()]);
  assert.strictEqual(dl.suggestedFilename(), 'letter ZEBRAQUARTZ.txt.vnfiles'); const marc = fs.readFileSync(await dl.path()); assert(!marc.includes('SECRETLINE'));
  await M.has('Encrypted 1 file'); await M.page.setInputFiles('#f-open', { name: 'm.vnfiles', mimeType: 'application/octet-stream', buffer: marc });
  await M.page.fill('#ask-pass', PASS); await M.page.click('.modal button[type=submit]'); await M.has('ready to save');
  const [dl2] = await Promise.all([M.page.waitForEvent('download'), M.page.click('#f-save-0')]);
  assert.strictEqual(dl2.suggestedFilename(), F1.name); assert(fs.readFileSync(await dl2.path()).equals(text));
  await M.page.setInputFiles('#f-open', { name: 'both.zip', mimeType: 'application/zip', buffer: plainZip }); await M.page.click('.modal .btn.primary');
  await M.page.waitForSelector('#f-saveall'); const [dl4] = await Promise.all([M.page.waitForEvent('download'), M.page.click('#f-saveall')]);
  const rez = fs.readFileSync(await dl4.path()); assert(rez.subarray(0, 2).toString() === 'PK' && rez.includes('scan.bin'), 'several received files can be saved as one zip');
  step('without direct disk access the encrypted file downloads, and opened files are offered with Save buttons');

  // ---------- direct sending between two devices ----------
  const B = await device('B', true);
  const pair = async (from, to) => {
    await from.tab('send'); await to.tab('send');
    await from.page.click('#f-connect'); await from.page.click('#pair-show'); await from.page.waitForSelector('#pair-code'); const code = await from.page.inputValue('#pair-code');
    await to.page.click('#f-connect'); await to.page.click('#pair-read'); await to.page.fill('#pair-in', code); await to.page.click('#pair-use'); await to.page.waitForSelector('#pair-wait');
    const reply = await to.page.inputValue('#pair-code'); await from.page.fill('#pair-in', reply); await from.page.click('#pair-use');
    await from.page.waitForSelector('#f-linked'); await to.page.waitForSelector('#f-linked');
    const w1 = await from.page.textContent('#f-check-words'), w2 = await to.page.textContent('#f-check-words'); assert.strictEqual(w1, w2, 'both devices show the same safety words'); assert.strictEqual(w1.split(' ').length, 4); (pair.seen = pair.seen || new Set()).add(w1);
  };
  await A.wipe('dest'); await pair(A, B);
  // a message that reaches a device before it has started listening is not lost (the other side's greeting can arrive that early)
  await A.page.evaluate(() => { F.link.listen(() => {}); F.link.listen(null); });                       // as if nobody were listening yet
  await B.page.evaluate(() => F.link.send({ t: 'x-probe', n: 1 }).then(() => F.link.send({ t: 'x-probe', n: 2 }))); await A.page.waitForTimeout(600);
  assert.deepStrictEqual(await A.page.evaluate(() => { const got = []; F.link.listen(m => got.push(m.t + m.n)); F.link.listen(m => { F.chain = F.chain.then(() => onFilesMsg(m)).catch(failIncoming); }); return got; }), ['x-probe1', 'x-probe2']);
  // the file choosers survive the screen being redrawn while a (slow, phone) picker is open, and the Send button says why it is off
  assert(await A.page.isDisabled('#f-send')); assert((await A.page.textContent('#f-why')).includes('Add files or photos'));
  assert(await A.page.evaluate(() => { const a = document.querySelector('#f-add'), d = document.querySelector('#f-adddir'); renderFiles(); render(); renderFiles(); return a === document.querySelector('#f-add') && d === document.querySelector('#f-adddir') && a.isConnected && document.querySelectorAll('#f-add').length === 1; }), 'one chooser, kept across redraws');
  // phones hand over photos that share a name: both are kept
  await A.page.setInputFiles('#f-add', [{ name: 'image.jpg', mimeType: 'image/jpeg', buffer: bytes(3000, 21) }, { name: 'image.jpg', mimeType: 'image/jpeg', buffer: bytes(4000, 22) }]);
  assert.deepStrictEqual(await A.page.$$eval('#f-list .n', n => n.map(x => x.textContent)), ['image.jpg', 'image (2).jpg']); assert(await A.page.isEnabled('#f-send')); assert.strictEqual(await A.page.locator('#f-why').count(), 0);
  // a send the other side never answers can be cancelled, and both sides return to normal
  await A.page.click('#f-send'); await B.page.waitForSelector('#f-accept'); assert(await A.page.isDisabled('#f-send'));
  await A.page.click('#f-cancel'); await A.toast('You cancelled the transfer'); await B.page.waitForFunction(() => !document.querySelector('#f-offer')); assert(await A.page.isEnabled('#f-send'));
  await A.page.evaluate(() => { F.picked = []; renderFiles(); });
  await A.page.setInputFiles('#f-adddir', path.join(tmp, 'Tax 2026')); await A.page.setInputFiles('#f-add', [F2]);
  await A.page.click('#f-send'); await B.page.waitForSelector('#f-accept');
  assert((await B.page.textContent('#f-offer')).includes('3 files')); assert.deepStrictEqual(await B.disk('dest'), {}, 'nothing is written before the receiver accepts');
  await B.page.click('#f-accept');
  await B.has('Received 3 files'); await A.has('confirmed each one arrived intact');
  dest = await B.disk('dest');
  assert.deepStrictEqual(Object.keys(dest).sort(), ['Tax 2026/receipts/r1.bin', 'Tax 2026/summary.txt', 'scan.bin']);
  assert.strictEqual(dest['scan.bin'], b64(big)); assert.strictEqual(dest['Tax 2026/summary.txt'], b64(text)); assert.strictEqual(dest['Tax 2026/receipts/r1.bin'], b64(small));
  step('three files including a folder and a 5 MB file stream to the other device and arrive byte-for-byte');

  // the other direction on the same connection, then a decline
  await B.wipe('dest'); await B.page.setInputFiles('#f-add', [F1]); await B.page.click('#f-send');
  await A.page.waitForSelector('#f-accept'); await A.page.click('#f-accept'); await A.has('Received 1 file');
  assert.strictEqual((await A.disk('dest'))[F1.name], b64(text)); await B.has('Sent 1 file');
  await A.page.setInputFiles('#f-add', [F1]); await A.page.click('#f-send'); await B.page.waitForSelector('#f-decline'); await B.page.click('#f-decline');
  await A.toast('declined the files'); assert.strictEqual(await A.page.locator('#f-list .n').count(), 1, 'declined files stay selected');
  step('either device can send on the same connection; declining is reported to the sender');

  // keep encrypted on arrival
  await B.wipe('dest'); await A.page.check('#f-sealed'); await A.page.click('#f-send'); await A.setPass();
  await B.page.waitForSelector('#f-accept'); assert((await B.page.textContent('#f-offer')).includes('an encrypted file')); assert(!(await B.page.textContent('#f-offer')).includes('ZEBRAQUARTZ'), 'the offer does not reveal names');
  await B.page.click('#f-accept'); await B.has('still encrypted'); await A.has('Sent 1 file, encrypted');
  dest = await B.disk('dest'); const got = Object.keys(dest); assert(got.length === 1 && got[0].endsWith('.vnfiles'));
  const sealedArc = Buffer.from(dest[got[0]], 'base64'); assert(!sealedArc.includes('SECRETLINE') && !sealedArc.includes('ZEBRAQUARTZ'));
  await B.wipe('dest'); await B.tab('files'); await B.page.setInputFiles('#f-open', { name: got[0], mimeType: 'application/octet-stream', buffer: sealedArc });
  await B.page.fill('#ask-pass', PASS); await B.page.click('.modal button[type=submit]'); await B.has('Decrypted');
  assert.strictEqual((await B.disk('dest'))[F1.name], b64(text)); await B.tab('send');
  // something arriving while on another tab is flagged on the Send tab
  await B.tab('tools'); await A.page.fill('#t-text', 'ping'); await A.page.click('#t-send'); await A.toast('The other device has it');
  await B.page.waitForFunction(() => document.querySelector('#tab-send').textContent.includes('\u2022')); await B.tab('send');
  assert.strictEqual(await B.page.inputValue('#t-received textarea'), 'ping'); assert(!(await B.page.textContent('#tab-send')).includes('\u2022'));
  step('"keep encrypted" delivers one sealed file with nothing readable on the receiving disk until it is opened with the passphrase');

  // text over the connection, and as an encrypted block that can travel through any channel
  const SECRET = 'wifi password: TANGERINE-42 \u2713\nsecond line';
  await A.page.fill('#t-text', SECRET); await A.page.click('#t-send'); await A.toast('The other device has it');
  await B.page.waitForSelector('#t-received'); assert.strictEqual(await B.page.inputValue('#t-received textarea'), SECRET); await A.page.waitForFunction(() => document.querySelector('#t-text').value === '', null, { timeout: 10000 });      // cleared once the other device confirms
  await A.page.fill('#t-text', SECRET); await A.page.click('#t-enc'); await A.setPass(); await A.page.waitForSelector('#t-out');
  const block = await A.page.inputValue('#t-out');
  assert(block.startsWith('-----VAULT NOTES ENCRYPTED TEXT-----\n') && block.trim().endsWith('-----END VAULT NOTES ENCRYPTED TEXT-----')); assert(!block.includes('TANGERINE') && !block.includes('wifi'));
  assert(block.split('\n').every(l => l.length <= 64), 'wrapped so it survives email');
  const mangled = 'Hi, here it is:\r\n> ' + block.split('\n').join('\r\n> ') + '\r\nthanks';        // quoted and re-wrapped by an email program
  await B.page.fill('#t-text', mangled); await B.page.click('#t-dec'); await B.page.fill('#ask-pass', 'wrong wrong wrong'); await B.page.click('.modal button[type=submit]'); await B.toast('Wrong passphrase');
  await B.page.click('#t-dec'); await B.page.fill('#ask-pass', PASS); await B.page.click('.modal button[type=submit]'); await B.page.waitForSelector('#t-out');
  assert.strictEqual(await B.page.inputValue('#t-out'), SECRET);
  await B.page.fill('#t-text', block.slice(0, block.length - 300)); await B.page.click('#t-dec'); await B.toast('Paste the whole encrypted block');
  await B.page.click('#t-clear'); assert.strictEqual(await B.page.locator('#t-out').count(), 0);
  assert.strictEqual(await B.page.evaluate(async () => (await Store.vaults()).length + localStorage.length - (localStorage.getItem('vn-device') ? 1 : 0)), 0, 'no text or files were stored by the app');
  step('text goes straight to the paired device, or becomes an encrypted block that survives being quoted in an email');

  // a memory-only receiver, and what happens when the connection drops
  await A.page.click('#f-disconnect'); await B.page.waitForSelector('#f-connect'); await A.page.waitForSelector('#f-connect');
  // a deliberate disconnect is announced to the other side and is not shown as a fault on either
  await B.toast('The other device disconnected'); assert.strictEqual(await B.page.locator('#f-dropped').count(), 0);
  assert.strictEqual(await A.page.locator('#f-dropped').count(), 0);
  await M.tab('send'); await pair(A, M); await A.page.setInputFiles('#f-add', [F2]); await A.page.click('#f-send');
  await M.page.waitForSelector('#f-accept'); assert.strictEqual(await M.page.textContent('#f-accept'), 'Receive'); await M.page.click('#f-accept');
  await M.has('Received 1 file'); await A.has('Sent 1 file');
  const [dl3] = await Promise.all([M.page.waitForEvent('download'), M.page.click('#f-save-0')]); assert(fs.readFileSync(await dl3.path()).equals(big));
  await A.page.setInputFiles('#f-add', [F2]); await A.page.click('#f-send'); await M.page.waitForSelector('#f-accept'); await M.page.context().close();
  await A.page.waitForFunction(() => F.result && F.result.paused && F.result.text.includes('The connection was lost part-way'), null, { timeout: 60000 }); await A.page.waitForSelector('#f-connect'); assert(await A.page.evaluate(() => F.picked.length >= 1 && !F.busy), 'the unsent files are kept ready'); await A.page.waitForSelector('#f-dropped'); const alog = await A.page.textContent('#f-droplog'); assert(alog.includes('connected') && alog.includes('ended:'), alog); assert((await A.page.textContent('#f-dropped')).includes('Connect again'));
  step('a browser without disk access receives into memory and saves; a dropped connection is reported and cleaned up');

  // the vault is untouched by the Files tab, and stays open while it is used
  await B.page.click('#tab-notes'); await B.page.click('#new-vault'); await B.page.fill('#cv-name', 'Mine'); await B.page.fill('#cv-pass', PASS); await B.page.fill('#cv-pass2', PASS); await B.page.click('#cv-go');
  await B.page.waitForSelector('#rc-sk'); await B.page.check('#rc-chk'); await B.page.click('#rc-go'); await B.page.waitForSelector('#new-note');
  await B.page.click('#new-note'); await B.page.fill('#ed-title', 'Still here'); await B.page.waitForFunction(() => document.querySelector('#ed-status')?.textContent === 'Saved and encrypted');
  await B.page.click('#to-files'); await B.page.waitForSelector('#f-drop'); assert(await B.page.evaluate(() => !!S.session));
  for (const t of ['send', 'tools', 'files']) { await B.tab(t); assert(await B.page.evaluate(() => !!S.session)); }
  await B.page.click('#tab-notes'); await B.page.waitForSelector('#list .item'); assert.strictEqual(await B.page.inputValue('#ed-title'), 'Still here');
  step('moving between all four tabs leaves an open vault open and its note in place');

  assert.deepStrictEqual(errors, [], 'console errors: ' + errors.join(' | '));
  console.log('ALL FILES-TAB CHECKS PASSED');
  await browser.close(); server.close();
})().catch(e => { console.error('FILES UI TEST FAIL:', (e.message || e).toString().split('\n').slice(0, 14).join('\n')); process.exit(1); });
