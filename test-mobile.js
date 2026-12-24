// The main screens at iPhone size: nothing wider than the screen, nothing clipped inside a box, no text box small enough to make an iPhone zoom.
const assert = require('assert');
const { chromium } = require('/opt/npm-tools/node_modules/playwright');
const fs = require('fs'), http = require('http');
(async () => {
  const html = fs.readFileSync(__dirname + '/index.html');
  const server = http.createServer((q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(html); }).listen(0);
  const url = 'http://localhost:' + server.address().port + '/';
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await ctx.route('https://**', r => r.abort());
  const page = await ctx.newPage(); await page.goto(url); await page.waitForSelector('#new-vault');
  const out = process.argv[2] || 'm';
  const wide = async n => { const w = await page.evaluate(() => { const bad = []; for (const e of document.querySelectorAll('body *')) { const r = e.getBoundingClientRect(); if (!r.width || e.closest('.tabs,.nav,#list .item,video,canvas') || /INPUT|TEXTAREA|SELECT/.test(e.tagName)) continue; if (r.right > innerWidth + 1 || r.left < -1 || e.scrollWidth > e.clientWidth + 1) bad.push((e.id || e.className || e.tagName) + ' ' + Math.round(r.left) + '..' + Math.round(r.right) + ' ' + e.scrollWidth + '>' + e.clientWidth); const fs = parseFloat(getComputedStyle(e).fontSize); }
    for (const e of document.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=file]),select,textarea')) if (e.getBoundingClientRect().width && parseFloat(getComputedStyle(e).fontSize) < 16) bad.push('small text in ' + (e.id || e.tagName)); return [document.documentElement.scrollWidth, bad.slice(0, 6)]; }); assert.deepStrictEqual(w[1], [], n + ': ' + JSON.stringify(w[1])); assert(w[0] <= 391, n + ' is ' + w[0] + ' wide'); console.log('ok  ', n); };
  const shot = async (n, full) => { await page.waitForTimeout(250); if (process.env.SHOT) await page.screenshot({ path: __dirname + '/shots/' + out + '-' + n + '.png', fullPage: !!full }); await wide(n); };
  const PASS = 'lamp river cactus violin orbit mango';
  await page.click('#new-vault'); await shot('1-create', true);
  await page.fill('#cv-name', 'Personal'); await page.fill('#cv-pass', PASS); await page.fill('#cv-pass2', PASS); await page.click('#cv-go'); await page.waitForSelector('#rc-sk'); await shot('2-recovery', true);
  await page.check('#rc-chk'); await page.click('#rc-go'); await page.waitForSelector('#new-note'); await shot('3-empty');
  for (const [t, b] of [['Boiler service and warranty details', 'Engineer came on the 3rd.\n- [ ] book next year\n- [x] pay invoice'], ['Passport', 'renew by June'], ['Wifi', 'guest network password']]) { await page.click('#new-note'); await page.fill('#ed-title', t); await page.fill('#ed-body', b); await page.waitForFunction(() => document.querySelector('#ed-status')?.textContent === 'Saved and encrypted'); if (t[0] === 'B') await shot('4-editing', true); const back = await page.$('#ed-back'); if (back && await back.isVisible()) await back.click(); }
  await shot('5-list');
  await page.click('#list .item'); await shot('6-read', true);
  const back = await page.$('#ed-back'); if (back && await back.isVisible()) await back.click();
  await page.click('#settings'); await shot('7-settings'); await page.evaluate(() => { const m = document.querySelector('.modal'); m.scrollTop = m.scrollHeight; }); await shot('7b-settings-end');
  await page.keyboard.press('Escape'); await page.evaluate(() => document.querySelector('#modal-root').replaceChildren());
  await page.click('#to-files'); await shot('8-files', true); await page.click('#tab-send'); await shot('9-send', true); await page.click('#tab-tools'); await shot('10-tools', true);
  await page.click('#tab-notes'); await page.click('#lock'); await shot('11-picker', true);
  console.log('ALL PHONE LAYOUT CHECKS PASSED'); await browser.close(); server.close(); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
