// Keys and signatures in real browsers: two people on separate "devices" swap public keys, then
// encrypt, decrypt, sign and check text and files for each other.
const { chromium } = require('/opt/npm-tools/node_modules/playwright');
const assert = require('assert');
const fs = require('fs'), path = require('path'), http = require('http');

(async () => {
  const step = s => console.log('ok  ', s);
  const html = fs.readFileSync(path.join(__dirname, 'index.html'));
  const server = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(html); }).listen(0);
  const url = 'http://localhost:' + server.address().port + '/';
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const errors = [];
  const person = async name => {
    const ctx = await browser.newContext({ viewport: { width: 420, height: 900 }, acceptDownloads: true });
    await ctx.addInitScript(() => { delete window.showSaveFilePicker; delete window.showDirectoryPicker; });
    const page = await ctx.newPage();
    page.on('pageerror', e => errors.push(name + ': ' + e)); page.on('console', m => { if (m.type() === 'error') errors.push(name + ': ' + m.text()); });
    await page.goto(url); await page.waitForSelector('#new-vault');
    const p = { page, name, pass: '',
      toast: t => page.waitForFunction(x => document.querySelector('#toast').textContent.includes(x), t),
      tool: async () => { await page.click('#tab-tools'); if (!(await page.locator('#tool-keys').count())) await page.click('#open-keys'); await page.waitForSelector('#tool-keys'); },
      out: async () => { await page.waitForSelector('#pk-out'); return page.inputValue('#pk-out'); },
      verdict: async () => { await page.waitForSelector('#pk-verdict'); return { text: await page.textContent('#pk-verdict'), cls: await page.getAttribute('#pk-verdict', 'class') }; },
      clear: async () => { if (await page.locator('#pk-clear').count()) await page.click('#pk-clear'); },
      fits: async () => assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), name + ': no sideways scrolling at phone width') };
    return p;
  };
  const makeVault = async p => {
    await p.page.click('#tab-notes'); await p.page.click('#new-vault'); await p.page.fill('#cv-name', p.name + ' vault'); await p.page.click('#cv-suggest'); p.pass = await p.page.textContent('#cv-suggested');
    await p.page.click('#cv-go'); await p.page.waitForSelector('#rc-sk', { timeout: 90000 }); await p.page.check('#rc-chk'); await p.page.click('#rc-go'); await p.page.waitForSelector('#new-note');
  };
  const A = await person('Ann'), B = await person('Bob');

  // ---- without a vault: no key, but the tool explains itself ----
  await A.tool(); assert(await A.page.isVisible('#pk-locked')); assert.strictEqual(await A.page.locator('#pk-create').count(), 0); assert.strictEqual(await A.page.locator('#pk-enc').count(), 0); await A.fits();
  await A.page.click('#tab-files'); await A.page.setInputFiles('#f-add', { name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('x') }); assert.strictEqual(await A.page.locator('#f-forkey').count(), 0, 'the key option is not shown until a vault with keys is open'); await A.page.evaluate(() => { F.picked = []; renderFiles(); });
  step('with no vault open the key tools are not offered and say why');

  // ---- each creates a key; they swap public keys ----
  for (const p of [A, B]) {
    await makeVault(p); await p.page.click('#to-files'); await p.tool();
    await p.page.click('#pk-create'); await p.toast('Enter the name');
    await p.page.fill('#pk-name', p.name + ' Example'); await p.page.click('#pk-create'); await p.page.waitForFunction(() => /^VNK2\./.test((document.querySelector('#pk-card') || {}).value || ''));
    p.card = await p.page.inputValue('#pk-card'); await p.page.waitForFunction(() => /^([0-9A-F]{4} ){4}[0-9A-F]{4}$/.test(document.querySelector('#pk-myfp').textContent)); p.fp = await p.page.textContent('#pk-myfp');
  }
  assert.notStrictEqual(A.card, B.card); assert.notStrictEqual(A.fp, B.fp);
  await A.page.fill('#pk-addcard', A.card); await A.page.click('#pk-add'); await A.toast('your own key');
  await A.page.fill('#pk-addcard', B.card.slice(0, 30) + 'x' + B.card.slice(31)); await A.page.click('#pk-add'); await A.toast('typo');
  await A.page.fill('#pk-addcard', 'From Bob:\n' + B.card + '\n'); await A.page.click('#pk-add'); await A.page.waitForSelector('#pk-people');
  await A.page.waitForFunction(fp => document.querySelector('#pk-people').textContent.includes('Bob Example') && document.querySelector('#pk-people').textContent.includes(fp), B.fp);
  await B.page.fill('#pk-addcard', A.card); await B.page.fill('#pk-addname', 'Ann (work)'); await B.page.click('#pk-add'); await B.page.waitForFunction(fp => (document.querySelector('#pk-people') || {}).textContent?.includes(fp), A.fp);
  assert((await B.page.textContent('#pk-people')).includes('Ann (work)')); await A.fits();
  // the private half is nowhere in what gets handed out, and is not stored readable
  const priv = await A.page.evaluate(() => [S.keys.me.ecdh.d, S.keys.me.ecdsa.d]); assert(priv.every(d => d && !A.card.includes(d)));
  const raw = await A.page.evaluate(async () => { const rs = await Store.items(S.vault.id, 'note'); return JSON.stringify(rs.map(r => ({ ...r, ct: Array.from(r.ct || []).map(b => String.fromCharCode(b)).join('') }))); });
  assert(priv.every(d => !raw.includes(d)) && !raw.includes('Bob Example'), 'keys and names are encrypted in storage'); assert.strictEqual(await A.page.evaluate(() => S.notes.size), 0, 'the key record is not shown as a note');
  step('each person creates a key; public keys are swapped, typos and own key refused; fingerprints match on both sides; private keys are stored encrypted');

  // ---- encrypted text, Ann to Bob ----
  const MSG = 'The safe code is 31-07-22 ✓\nsecond line';
  await A.page.fill('#pk-text', MSG); await A.page.click('#pk-enc'); const sealed = await A.out();
  assert(sealed.startsWith('-----VAULT NOTES MESSAGE-----') && !sealed.includes('31-07-22'));
  await A.clear(); await A.page.fill('#pk-text', sealed); await A.page.click('#pk-dec'); await A.toast('different key');     // Ann cannot open what she made for Bob
  await B.page.fill('#pk-text', 'forwarded:\n> ' + sealed.split('\n').join('\n> ')); await B.page.click('#pk-dec'); assert.strictEqual(await B.out(), MSG); await B.clear();
  const lines = sealed.split('\n'); lines[3] = lines[3].slice(0, 10) + (lines[3][10] === 'A' ? 'B' : 'A') + lines[3].slice(11);
  await B.page.fill('#pk-text', lines.join('\n')); await B.page.click('#pk-dec'); await B.toast('damaged or incomplete'); assert.strictEqual(await B.page.locator('#pk-out').count(), 0);
  step('text encrypted for Bob opens only with Bob\'s key, survives being quoted in an email, and a damaged copy is refused');

  // ---- signed text ----
  await A.page.fill('#pk-text', 'I agree to the sale.  \nAnn'); await A.page.click('#pk-sign'); const signed = await A.out(); assert(signed.includes('I agree to the sale.') && signed.includes('VNSIG1.'));
  await A.clear();
  await B.page.fill('#pk-text', signed.replace(/\n/g, '\r\n')); await B.page.click('#pk-verify'); let v = await B.verdict(); assert(v.text.includes('Genuine: signed by Ann (work)') && v.cls === 'good', v.text);
  assert.strictEqual(await B.out(), 'I agree to the sale.\nAnn'); await B.clear();
  await B.page.fill('#pk-text', signed.replace('agree', 'do not agree')); await B.page.click('#pk-verify'); v = await B.verdict(); assert(v.text.includes('NOT genuine') && v.cls === 'bad'); await B.clear();
  // a stranger with no vault open can still check it, and is told the signer is unknown
  const C = await person('Cat'); await C.tool(); await C.page.fill('#pk-text', signed); await C.page.click('#pk-verify'); v = await C.verdict();
  assert(v.text.includes('unchanged') && v.text.includes('not in your list') && v.cls === 'warn'); assert((await C.page.textContent('#pk-result')).includes(A.fp)); await C.fits();
  step('signed text is confirmed as Ann\'s by Bob, a changed word is caught, and a stranger sees an unknown signer with the right fingerprint');

  // ---- files: encrypt for a person, then sign and check ----
  const doc = Buffer.from('Deed of sale ZEBRAQUARTZ. '.repeat(20000));
  await A.page.click('#tab-files'); await A.page.setInputFiles('#f-add', { name: 'deed.txt', mimeType: 'text/plain', buffer: doc }); await A.page.click('#f-forkey'); await A.page.waitForSelector('#fk-to');
  assert.deepStrictEqual(await A.page.$$eval('#fk-to option', o => o.map(x => x.textContent)), ['Bob Example', 'Myself (Ann Example)']);
  const [dl] = await Promise.all([A.page.waitForEvent('download'), A.page.click('#fk-go')]); assert.strictEqual(dl.suggestedFilename(), 'deed.txt.vnpk');
  const vnpk = fs.readFileSync(await dl.path()); assert(!vnpk.includes('ZEBRAQUARTZ') && !vnpk.includes('deed.txt') && vnpk.length < doc.length);
  await A.page.waitForFunction(() => (document.querySelector('#f-result')?.textContent || '').includes('for Bob Example'));
  await A.page.setInputFiles('#f-open', { name: 'deed.txt.vnpk', mimeType: 'application/octet-stream', buffer: vnpk }); await A.toast('different key');
  await C.page.click('#tab-files'); await C.page.setInputFiles('#f-open', { name: 'deed.txt.vnpk', mimeType: 'application/octet-stream', buffer: vnpk }); await C.toast('Open the vault that holds your key');
  await B.page.click('#tab-files'); await B.page.setInputFiles('#f-open', { name: 'deed.txt.vnpk', mimeType: 'application/octet-stream', buffer: vnpk });
  await B.page.waitForFunction(() => (document.querySelector('#f-result')?.textContent || '').includes('with your key'), null, { timeout: 60000 });
  const got = await B.page.evaluate(async () => ({ path: F.result.kept[0].path, text: await F.result.kept[0].blob.text() })); assert.strictEqual(got.path, 'deed.txt'); assert.strictEqual(got.text, doc.toString());
  const bad = Buffer.from(vnpk); bad[bad.length - 50] ^= 1;
  await B.page.setInputFiles('#f-open', { name: 'bad.vnpk', mimeType: 'application/octet-stream', buffer: bad }); await B.page.waitForFunction(() => /damaged|changed|incomplete/i.test(document.querySelector('#toast').textContent));
  step('a file encrypted for Bob hides its name and contents, opens for Bob only, and a tampered copy is refused');

  await A.tool(); await A.page.setInputFiles('#pk-file', { name: 'deed.txt', mimeType: 'text/plain', buffer: doc }); await A.page.waitForSelector('#pk-signfile'); await A.page.click('#pk-signfile');
  await A.page.waitForSelector('#pk-savesig'); const sig = await A.out(); assert(/^VNSIG1\./.test(sig));
  const [sdl] = await Promise.all([A.page.waitForEvent('download'), A.page.click('#pk-savesig')]); assert.strictEqual(sdl.suggestedFilename(), 'deed.txt.vnsig'); const sigFile = fs.readFileSync(await sdl.path());
  await B.tool(); await B.clear(); await B.page.setInputFiles('#pk-file', { name: 'deed-copy.txt', mimeType: 'text/plain', buffer: doc }); await B.page.waitForSelector('#pk-sig');
  await B.page.click('#pk-verifyfile'); await B.toast('Paste the signature');
  await B.page.setInputFiles('#pk-sigfile', { name: 'deed.txt.vnsig', mimeType: 'text/plain', buffer: sigFile }); await B.page.waitForFunction(() => document.querySelector('#pk-sig').value.startsWith('VNSIG1.'));
  await B.page.click('#pk-verifyfile'); v = await B.verdict(); assert(v.text.includes('Genuine: signed by Ann (work)') && v.cls === 'good', v.text); await B.clear();
  await B.page.setInputFiles('#pk-file', { name: 'deed.txt', mimeType: 'text/plain', buffer: Buffer.concat([doc, Buffer.from(' ')]) }); await B.page.waitForFunction(() => document.querySelector('#pk-fname').textContent.includes('deed.txt,'));
  await B.page.click('#pk-verifyfile'); v = await B.verdict(); assert(v.text.includes('NOT genuine') && v.cls === 'bad'); await B.fits();
  step('a file signature is confirmed as Ann\'s and one extra byte in the file is caught');

  // ---- the key survives lock and unlock, and travels in a backup package ----
  await A.page.click('#tab-notes'); await A.page.click('#lock'); await A.page.waitForSelector('[data-open]');
  await A.tool(); assert(await A.page.isVisible('#pk-locked')); assert.strictEqual(await A.page.evaluate(() => S.keys), null, 'keys leave memory on lock');
  await A.page.click('#tab-notes'); await A.page.click('[data-open]'); await A.page.fill('#ul-pass', A.pass); await A.page.click('#ul-go'); await A.page.waitForSelector('#new-note', { timeout: 90000 });
  await A.page.click('#to-files'); await A.tool(); await A.page.waitForFunction(c => (document.querySelector('#pk-card') || {}).value === c, A.card); assert((await A.page.textContent('#pk-people')).includes('Bob Example'));
  await A.page.fill('#pk-text', sealed); await A.page.click('#pk-dec'); await A.toast('different key');
  await B.page.fill('#pk-text', 'reply for Ann'); await B.page.click('#pk-enc'); const reply = await B.out();
  await A.clear(); await A.page.fill('#pk-text', reply); await A.page.click('#pk-dec'); assert.strictEqual(await A.out(), 'reply for Ann');
  step('after locking, the key is gone from memory; after unlocking it is back and still opens messages');

  // ---- sharing a copy of one item ----
  { const sleep = ms => new Promise(r => setTimeout(r, ms)), saved = p => p.waitForFunction(() => document.querySelector('#ed-status')?.textContent === 'Saved and encrypted'), pa = A.page, pb = B.page;
    const bobKeys = await pb.evaluate(() => S.keys.me.keys), annKnown = await pb.evaluate(k => S.keys.people.some(p => p.keys === k), await pa.evaluate(() => S.keys.me.keys)); assert(annKnown);
    await pa.click('#tab-notes'); await pa.click('#new-item'); await pa.click('#ni-login'); await pa.fill('#ed-title', 'Streaming'); await pa.fill('#fk-user', 'family@example.com'); await pa.fill('#fk-pass', 'SHAREDSECRET-1'); await pa.fill('#ed-folder', 'Private/Folder'); await pa.fill('#ed-body', 'profile 2 is yours'); await sleep(100); await saved(pa); await pa.click('#ed-mode');
    await pa.click('#ed-share'); await A.fits(); await pa.selectOption('#sh-to', bobKeys); await pa.click('#sh-msg'); await pa.waitForSelector('#sh-out'); const msg = await pa.inputValue('#sh-out'); assert(!msg.includes('SHAREDSECRET')); await pa.click('.modal >> text=Done');
    await B.tool(); await B.clear(); await pb.fill('#pk-text', msg); await pb.click('#pk-dec'); await pb.waitForSelector('#ri-add'); assert.strictEqual(await pb.textContent('#ri-title'), 'Streaming'); assert(/^From Ann.*confirmed by their signature/.test(await pb.textContent('#ri-from')), await pb.textContent('#ri-from')); await B.fits(); await pb.click('#ri-add'); await pb.waitForSelector('#ed-view');
    const got = await pb.evaluate(() => ({ type: E.note.type, body: E.note.body, folder: E.note.folder, user: fieldOf(E.note, 'user'), pass: fieldOf(E.note, 'pass'), blob: JSON.stringify(E.note) })); assert.deepStrictEqual([got.type, got.body, got.folder, got.user, got.pass], ['login', 'profile 2 is yours', '', 'family@example.com', 'SHAREDSECRET-1']); assert(!got.blob.includes('Private/Folder'));
    step('one login is shared as a message and lands in the other vault as a login, with the sender confirmed');
    // with attachments, as a file
    if (!(await pa.isVisible('#att-file').catch(() => false))) await pa.click('#ed-mode'); await pa.click('summary:has-text("Files and photos")'); await pa.setInputFiles('#att-file', [{ name: 'guide.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF GUIDEBYTES') }]); await pa.waitForFunction(() => document.querySelectorAll('#ed-atts .arow').length === 1); await saved(pa); await pa.click('#ed-mode');
    await pa.click('#ed-share'); await pa.selectOption('#sh-to', bobKeys); assert(await pa.isDisabled('#sh-msg')); const [dl] = await Promise.all([pa.waitForEvent('download'), pa.click('#sh-file')]); const file = fs.readFileSync(await dl.path()); assert(!file.includes('GUIDEBYTES') && !file.includes('Streaming') && dl.suggestedFilename() === 'shared-item.vnpk');
    await pb.click('#to-files'); await pb.click('#tab-files'); await pb.setInputFiles('#f-open', { name: 'shared-item.vnpk', mimeType: 'application/octet-stream', buffer: file }); await pb.waitForSelector('#ri-add'); await pb.click('#ri-add'); await pb.waitForSelector('#rd-atts'); assert.strictEqual(await pb.evaluate(async () => new TextDecoder().decode(await VN.openItem(S.session, await Store.get(E.note.atts[0].id)))), '%PDF GUIDEBYTES'); step('an item with a file is shared as a file, and nothing about it shows from outside');
    // not addressed to this person, tampered with, or full of nonsense
    const craft = async (item, sigFrom) => { const m = await pa.evaluate(async ([item, signIt, to]) => { const te = new TextEncoder(), s = JSON.stringify(item), d = te.encode(JSON.stringify({ item: s, sig: signIt ? await PK.sign(S.keys.me, await PK.shaHex(te.encode(s)), 'item') : null })), parts = []; for await (const p of await sealForKey(to, [{ path: 'vault-notes-item.json', size: d.length, stream: async function* () { yield d; } }])) parts.push(p); return MSG[0] + '\n' + VN.b64(new Uint8Array(await new Blob(parts).arrayBuffer())) + '\n' + MSG[1]; }, [item, sigFrom, bobKeys]); await pb.click('#to-files').catch(() => {}); await B.tool(); await B.clear(); await pb.fill('#pk-text', m); await pb.click('#pk-dec'); };
    if (await pb.isVisible('#to-files')) await pb.click('#to-files'); await craft({ v: 1, to: 'someone else', title: 'Passed on', body: '', fields: [], atts: [] }, true); await pb.waitForSelector('#ri-from'); assert(/does not match/.test(await pb.textContent('#ri-from'))); await pb.click('text=Do not add');
    await craft({ v: 1, to: bobKeys, title: { x: 1 }, body: 5, type: 'constructor', tags: 'no', fields: [null, 7, { label: 'ok', value: 'v', key: '__proto__', kind: 'evil', open: 'yes', extra: 1 }], atts: null, id: 'x', trashedAt: 5 }, false); await pb.waitForSelector('#ri-from'); assert(/not signed/.test(await pb.textContent('#ri-from'))); await pb.click('#ri-add'); await pb.waitForSelector('#ed-view'); const odd = await pb.evaluate(() => ({ t: E.note.title, ty: E.note.type || null, f: E.note.fields, tr: E.note.trashedAt, id: E.note.id })); assert.deepStrictEqual([odd.t, odd.ty, odd.f, odd.tr], ['', null, [{ label: 'ok', value: 'v' }], null]); assert.notStrictEqual(odd.id, 'x');
    step('a copy meant for someone else is flagged, an unsigned one says so, and unexpected contents are not taken in');
    await pa.click('#to-files'); await A.tool(); await pb.click('#to-files'); await B.tool(); }

  // ---- a key made before the quantum-resistant half gets one by itself, with the same fingerprint ----
  await B.page.click('#tab-tools'); if (await B.page.locator('#tool-back').count()) await B.page.click('#tool-back');
  await B.page.evaluate(async () => { await saveKeys(k => { delete k.me.kem; delete k.me.kemSig; }); T.pk.cardFor = null; T.pk.card = ''; }); await B.page.click('#open-keys'); await B.page.waitForFunction(() => /^VNK2\./.test((document.querySelector('#pk-card') || {}).value || ''));
  assert.strictEqual(await B.page.textContent('#pk-myfp'), B.fp); const made = await B.page.evaluate(() => S.keys.me.kem); await B.page.evaluate(async () => { await saveKeys(k => { delete k.me.kem; delete k.me.kemSig; }); await ensureKem(); }); assert.strictEqual(await B.page.evaluate(() => S.keys.me.kem), made, 'every device works out the same half');
  // somebody who still has the older card can go on using it, is told, and the new card replaces it without a second entry
  await A.page.click('#tab-tools'); if (await A.page.locator('#tool-back').count()) await A.page.click('#tool-back'); await A.page.evaluate(async k => { await saveKeys(x => { const p = x.people.find(p => p.keys === k); if (p) delete p.kem; else x.people.push({ name: 'Bee', keys: k, at: 1 }); }); }, await B.page.evaluate(() => S.keys.me.keys)); await A.page.click('#open-keys'); assert((await A.page.textContent('#pk-people')).includes('not quantum-resistant'));
  const send = async t => { await A.clear(); await B.clear(); await A.page.fill('#pk-text', t); await A.page.selectOption('#pk-to', await B.page.evaluate(() => S.keys.me.keys)); await A.page.click('#pk-enc'); await A.page.waitForSelector('#pk-out'); const m = await A.page.inputValue('#pk-out'); await A.page.click('#pk-clear'); await B.page.fill('#pk-text', m); await B.page.click('#pk-dec'); await B.page.waitForFunction(t => (document.querySelector('#pk-out') || {}).value === t, t); await B.page.click('#pk-clear'); return Buffer.from(m.split('\n').slice(1, -1).join(''), 'base64').subarray(0, 5).toString(); };
  assert.strictEqual(await send('to the older key'), 'VNPK1'); const people = await A.page.evaluate(() => S.keys.people.length); await A.page.fill('#pk-addcard', await B.page.inputValue('#pk-card')); await A.page.click('#pk-add'); await A.page.waitForFunction(() => !document.querySelector('#pk-people').textContent.includes('not quantum-resistant')); assert.strictEqual(await A.page.evaluate(() => S.keys.people.length), people); assert.strictEqual(await send('to the newer key'), 'VNPK2');
  // the longer card still fits in a QR code that can be read back
  assert.strictEqual(await A.page.evaluate(async c => { const cv = document.createElement('canvas'); drawQR(cv, c); const big = document.createElement('canvas'), k = Math.ceil(1000 / cv.width); big.width = big.height = cv.width * k; const g = big.getContext('2d'); g.imageSmoothingEnabled = false; g.drawImage(cv, 0, 0, big.width, big.height); const d = g.getImageData(0, 0, big.width, big.height), r = jsQR(d.data, d.width, d.height); return r && r.data === c; }, await B.page.inputValue('#pk-card')), true);
  step('an older key gains its second half by itself, keeps its fingerprint, and both kinds of card work');
  assert.deepStrictEqual(errors, [], 'console errors: ' + errors.join(' | '));
  await browser.close(); server.close();
  console.log('ALL KEYS CHECKS PASSED');
})().catch(e => { console.error('KEYS TEST FAIL:', String(e && e.stack || e).slice(0, 900)); process.exit(1); });
