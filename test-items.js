// What can be put in a note, in a real browser: photos are cleaned on the way in; a part changed on two devices is chosen between; logins, cards and the rest.
const { chromium } = require('/opt/npm-tools/node_modules/playwright');
const fs = require('fs'), http = require('http'), path = require('path'), assert = require('assert');
(async () => {
  const html = fs.readFileSync(__dirname + '/index.html'), server = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(html); }).listen(0), url = 'http://localhost:' + server.address().port + '/';
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] }), errors = [], step = s => console.log('ok  ', s), PASS = 'lamp river cactus violin orbit mango';
  const c = await browser.newContext({ viewport: { width: 390, height: 844 } }); await c.route('https://**', r => r.abort()); const p = await c.newPage(); p.setDefaultTimeout(20000); p.on('pageerror', e => errors.push(String(e))); await p.goto(url);
  await p.click('#new-vault'); await p.fill('#cv-name', 'Items'); await p.fill('#cv-pass', PASS); await p.fill('#cv-pass2', PASS); await p.click('#cv-go'); await p.waitForSelector('#rc-sk'); await p.check('#rc-chk'); await p.click('#rc-go'); await p.waitForSelector('#new-note');
  const saved = () => p.waitForFunction(() => document.querySelector('#ed-status')?.textContent === 'Saved and encrypted');
  const d = fs.mkdtempSync(path.join(require('os').tmpdir(), 'vni-'));
  require('child_process').execFileSync('python3', ['-c', `
import sys, os
from PIL import Image
d = sys.argv[1]; im = Image.radial_gradient('L').resize((300, 180)).convert('RGB')
ex = Image.Exif(); ex[0x010F] = 'Apple'; ex[0x0110] = 'iPhone 15 Pro'; ex[0x0112] = 6; ex[0x013B] = 'SECRETNAME'
gps = ex.get_ifd(0x8825); gps[1] = 'N'; gps[2] = (51.0, 30.0, 26.0)
im.save(os.path.join(d, 'holiday.jpg'), exif=ex); im.save(os.path.join(d, 'pic.bmp')); im.save(os.path.join(d, 'anim.gif'))
open(os.path.join(d, 'broken.jpg'), 'w').write('not a picture'); open(os.path.join(d, 'plain.txt'), 'w').write('hello')`, d]);
  const add = async names => { const n = await p.locator('#ed-atts .arow').count(); await p.setInputFiles('#att-file', names.map(f => path.join(d, f))); await p.waitForFunction(k => document.querySelectorAll('#ed-atts .arow').length === k, n + names.length); await saved(); };
  const held = () => p.evaluate(async () => Promise.all(E.note.atts.map(async a => { const b = await VN.openItem(S.session, await Store.get(a.id)); return { name: a.name, mime: a.mime, size: a.size, len: b.length, bytes: Array.from(b) }; })));
  await p.click('#new-note'); await p.fill('#ed-title', 'Photos'); await saved(); await p.click('summary:has-text("Files and photos")');
  await add(['holiday.jpg', 'pic.bmp', 'anim.gif', 'broken.jpg', 'plain.txt']);
  assert(/broken.jpg could not be cleaned/.test(await p.textContent('#toast')));
  let h = await held(); const by = n => h.find(x => x.name === n), raw = n => fs.readFileSync(path.join(d, n));
  assert.deepStrictEqual(h.map(x => x.name), ['holiday.jpg', 'pic.jpg', 'anim.gif', 'broken.jpg', 'plain.txt']);
  assert(raw('holiday.jpg').includes('SECRETNAME')); assert(!Buffer.from(by('holiday.jpg').bytes).includes('SECRETNAME') && !Buffer.from(by('holiday.jpg').bytes).includes('iPhone'));
  for (const x of h) assert.strictEqual(x.size, x.len); assert.strictEqual(by('pic.jpg').mime, 'image/jpeg'); for (const n of ['anim.gif', 'broken.jpg', 'plain.txt']) assert(Buffer.from(by(n).bytes).equals(raw(n)), n + ' is kept as it was');
  step('photos are cleaned as they are added; other files are untouched; one that cannot be read is kept and said so');
  await p.click('#settings'); assert(await p.isChecked('#set-clean')); await p.uncheck('#set-clean'); await p.evaluate(() => document.querySelector('#modal-root').replaceChildren());
  if (!(await p.locator('#att-file').count())) await p.click('#ed-mode'); if (!(await p.isVisible('#ed-atts'))) await p.click('summary:has-text("Files and photos")');
  await add(['holiday.jpg']); h = await held(); assert(Buffer.from(h[h.length - 1].bytes).equals(raw('holiday.jpg'))); step('the switch in Settings keeps photos exactly as they are');
  // the same part changed on another device before syncing: the person is asked
  const elsewhere = async (title, change, sinceTitle) => p.evaluate(async ([title, change]) => {
    // plays the part of a second device: takes the note as last agreed, changes it there, and hands it over
    const c = ctx(), rec = await Store.get([...S.notes.values()].find(n => n.title === title).id), base = await VN.openJSON(S.session, rec); window.__agreed = window.__agreed || {}; if (!change) { S.vault.sync = { base: { t: Object.fromEntries((await Store.manifest(S.vault.id)).map(m => [m.id, Sync.keyOf(m)])) } }; window.__agreed[rec.id] = base; return; }
    const was = window.__agreed[rec.id], n = structuredClone(was); Object.assign(n, change); n.updated = Date.now(); const t = Sync.tick(); Sync.stampParts(n, was, t);
    const r = { id: rec.id, vaultId: S.vault.id, type: 'note', ref: '', mt: Sync.tick(), dv: 'other', ...(await VN.sealJSON(S.session, rec.id, 'note', n)) }; r.sig = await VN.signItem(S.session, r);
    const st = await Sync.mergeRemote(c, null, [r], 't', async () => null); await afterPull(st);
  }, [title, change]);
  const edit = async (t, body) => { if (!(await p.isVisible('#list .item'))) await p.click('#ed-back'); await p.click('#list .item:has-text("' + t + '")'); await p.click('#ed-mode'); await p.fill('#ed-body', body); await sleep(100); await saved(); };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  await p.click('#ed-back'); await p.click('#new-note'); await p.fill('#ed-title', 'Plan'); await p.fill('#ed-body', 'agreed text'); await saved(); await elsewhere('Plan');
  await edit('Plan', 'typed here'); await elsewhere('Plan', { body: 'typed there', folder: 'Trips' });
  await p.waitForSelector('#ed-clash'); assert(/The text changed on two devices/.test(await p.textContent('#ed-clash'))); assert.strictEqual(await p.inputValue('#ed-body'), 'typed there'); assert.strictEqual(await p.inputValue('#ed-folder'), 'Trips');
  if (process.env.SHOT) { await p.click('#ed-choose'); await p.waitForSelector('#clash-other'); await p.screenshot({ path: 'shots/clash.png' }); await p.click('text=Decide later'); }
  await p.click('#ed-choose'); assert((await p.textContent('#clash-text')).includes('here')); await p.click('#clash-other'); await p.waitForFunction(() => !document.querySelector('#ed-clash')); assert.strictEqual(await p.inputValue('#ed-body'), 'typed here'); assert.strictEqual(await p.inputValue('#ed-folder'), 'Trips', 'the other device\'s folder stays');
  await saved(); await p.click('#ed-history'); await p.waitForSelector('.vlist button'); assert.strictEqual(await p.locator('.vlist button').count() >= 2, true); await p.click('text=Close'); step('when one part changed on two devices you choose, and the other stays in History');
  await elsewhere('Plan'); await edit('Plan', 'here again'); await elsewhere('Plan', { body: 'there again' }); await p.click('#ed-choose'); await p.click('#clash-both'); await p.waitForFunction(() => /there again[\s\S]*here again/.test(document.querySelector('#ed-body').value)); step('or keeps both texts');
  // a sync landing while typing: other parts come in, the text being typed and the cursor stay
  await saved(); await elsewhere('Plan'); await p.evaluate(() => { clearTimeout(E.timer); window.__save = saveCurrent; }); await p.focus('#ed-body'); await p.evaluate(() => { const b = document.querySelector('#ed-body'); b.value = 'still typing this'; b.dispatchEvent(new Event('input')); clearTimeout(E.timer); b.setSelectionRange(5, 5); });
  await elsewhere('Plan', { title: 'Plan B', tags: ['new'] }); assert.strictEqual(await p.inputValue('#ed-title'), 'Plan B'); assert.strictEqual(await p.inputValue('#ed-body'), 'still typing this'); assert.deepStrictEqual(await p.evaluate(() => [document.activeElement.id, document.activeElement.selectionStart]), ['ed-body', 5]);
  await p.evaluate(() => saveCurrent()); assert.deepStrictEqual(await p.evaluate(() => { const n = [...S.notes.values()].find(n => n.title === 'Plan B'); return [n.body, n.tags]; }), ['still typing this', ['new']]); step('a sync that lands while typing brings in the other parts and leaves the typing alone');
  // ---- item types ----
  const fits = async () => assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth && ![...document.querySelectorAll('.ebody *, .top *, .modal *')].some(e => { const r = e.getBoundingClientRect(); return r.width && (r.right > innerWidth + 1 || r.left < -1); })), 'fits a phone'), toList = async () => { if (await p.isVisible('#ed-back')) await p.click('#ed-back'); };
  const add2 = async (type, title, vals) => { await toList(); await p.click('#new-item'); await fits(); await p.click('#ni-' + type); await p.fill('#ed-title', title); for (const [k, v] of Object.entries(vals)) await p.fill('#fk-' + k, v); await sleep(100); await saved(); await fits(); };
  await add2('login', 'Shop', { site: 'shop.example.com', user: 'me@example.com' }); await p.click('#fk-gen'); await saved(); const made = await p.inputValue('#fk-pass'); assert(made.length === 20 && /[a-z]/.test(made) && /[A-Z]/.test(made) && /\d/.test(made) && /[^A-Za-z\d]/.test(made)); assert(/Strength: /.test(await p.textContent('#fk-note'))); assert.strictEqual(await p.textContent('#sum-fields'), 'Login details');
  await p.locator('#ed-fields .frow input[type=password]').fill('JBSWY3DPEHPK3PXP'); await p.waitForFunction(() => /^\d{3} ?\d{3}/.test((document.querySelector('#ed-fields .otp') || {}).textContent || '')); await saved(); if (process.env.SHOT) await p.screenshot({ path: 'shots/login-edit.png', fullPage: true });
  await p.click('#ed-mode'); await p.waitForSelector('#ed-view'); await fits(); if (process.env.SHOT) await p.screenshot({ path: 'shots/login-read.png', fullPage: true }); let txt = await p.textContent('#ed-view'); assert(txt.includes('Login') && txt.includes('me@example.com') && !txt.includes(made)); assert.strictEqual(await p.getAttribute('#rd-open', 'href'), 'https://shop.example.com/'); assert.strictEqual(await p.locator('#rd-passnote').count(), 0);
  step('a login: generated password, two-factor code, website link, password hidden');
  await add2('login', 'Forum', { site: 'javascript:alert(1)', user: 'me', pass: made }); await p.click('#ed-mode'); assert.strictEqual(await p.locator('#rd-open').count(), 0, 'only web addresses get an Open button'); assert(/same password is used for Shop/.test(await p.textContent('#rd-passnote'))); await add2('login', 'Weak one', { pass: 'monkey1' }); await p.click('#ed-mode'); assert(/weak/.test(await p.textContent('#rd-passnote'))); step('weak and reused passwords are pointed out');
  assert.deepStrictEqual(await p.evaluate(() => ['example.com', 'http://a.b/c', 'localhost', 'ftp://a.b', 'data:text/html,x', 'a b.com', 'example.com:8443/x', ''].map(siteUrl)), ['https://example.com/', 'http://a.b/c', null, null, null, null, 'https://example.com:8443/x', null]);
  await add2('card', 'Visa', { holder: 'A N Other', number: '4111111111111111', cvv: '999' }); await add2('bank', 'Joint', { bank: 'Example Bank', number: '12345678' }); await add2('id', 'Passport', { kind: 'Passport', number: 'X1234567' }); await add2('licence', 'Editor', { key: 'AAAA-BBBB' });
  await add2('wifi', 'Home', { ssid: 'My;Net', pass: 'pa:ss\\word' }); await p.click('#ed-mode'); await p.click('#rd-wifi'); await fits(); assert.strictEqual(await p.evaluate(() => wifiText(E.note)), 'WIFI:T:WPA;S:My\\;Net;P:pa\\:ss\\\\word;;'); await p.click('.modal >> text=Done'); step('cards, bank accounts, documents, licences and Wi-Fi with a QR code to join');
  await toList(); const find = async q => { await p.fill('#search', q); return p.$$eval('#list .item .t', e => e.map(x => x.textContent)); }; assert.deepStrictEqual(await find('me@example'), ['Shop']); assert.deepStrictEqual(await find('4111'), [], 'hidden values are never searched'); assert.deepStrictEqual(await find('monkey1'), []); await p.fill('#search', '');
  const nav = await p.textContent('#nav'); assert(/Logins3/.test(nav.replace(/\s/g, '')) && /Card1/.test(nav.replace(/\s/g, ''))); await p.click('#nav button:has-text("Logins")'); assert.strictEqual(await p.locator('#list .item').count(), 3); await p.click('#nav button:has-text("All notes")');
  // replacing a password keeps the old one, even moments after the last change
  await p.click('#list .item:has-text("Forum")'); await p.click('#ed-mode'); const was = await p.inputValue('#fk-pass'); await p.click('#fk-gen'); await p.waitForFunction(w => document.querySelector('#fk-pass').value !== w, was); await sleep(100); await saved(); assert((await p.evaluate(async () => (await loadVersions(E.note.id)).map(v => fieldOf(v.note, 'pass')))).includes(was)); await toList();
  // an existing note becomes a login and back, losing nothing
  await p.click('#list .item:has-text("Plan B")'); await p.click('#ed-mode'); await p.selectOption('#ed-type', 'login'); await p.fill('#fk-user', 'converted'); await saved(); assert.strictEqual(await p.inputValue('#ed-body'), 'still typing this'); await p.selectOption('#ed-type', 'note'); await saved(); assert.deepStrictEqual(await p.evaluate(() => [E.note.type, E.note.fields]), [undefined, [{ label: 'Username or email', value: 'converted' }]]); step('a note can be turned into a login and back; search and the side list know the kinds');
  // MORE
  assert.deepStrictEqual(errors, []); console.log('ALL ITEM TESTS PASSED'); await browser.close(); server.close(); process.exit(0);
})().catch(e => { console.error('FAIL', e.message, (e.stack.split('\n').filter(l => /test-/.test(l))[0])); process.exit(1); });
