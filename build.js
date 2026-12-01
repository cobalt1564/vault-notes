// Inlines core.js into app.src.html to produce the single-file app (index.html).
const fs = require('fs'), path = require('path');
const dir = __dirname;
const core = fs.readFileSync(path.join(dir, 'core.js'), 'utf8').replace(/\nif \(typeof module[^\n]*\n?$/, '\n');
const src = fs.readFileSync(path.join(dir, 'app.src.html'), 'utf8');
if (!src.includes('/*__CORE__*/')) throw new Error('placeholder missing');
const argon = fs.readFileSync(path.join(dir, 'vendor', 'hash-wasm-4.12.0-argon2.umd.min.js'), 'utf8');
if (/<\/script/i.test(argon) || !src.includes('/*__ARGON__*/')) throw new Error('argon bundle problem');
const strip = f => fs.readFileSync(path.join(dir, f), 'utf8').replace(/\nif \(typeof module[^\n]*\n?$/, '\n');
const more = strip('sync.js') + '\n' + strip('dropbox.js') + '\n' + strip('peer.js');
const qr = fs.readFileSync(path.join(dir, 'vendor', 'qrcode-generator-1.4.4.min.js'), 'utf8') + '\n' + fs.readFileSync(path.join(dir, 'vendor', 'jsqr-1.4.0.min.js'), 'utf8');
if (/<\/script/i.test(qr) || !src.includes('/*__QR__*/')) throw new Error('qr bundle problem');
if (!src.includes('/*__MODULES__*/')) throw new Error('modules placeholder missing');
fs.writeFileSync(path.join(dir, 'index.html'), src.replace('/*__CORE__*/', () => core).replace('/*__ARGON__*/', () => argon).replace('/*__MODULES__*/', () => more).replace('/*__QR__*/', () => qr));
console.log('built index.html', fs.statSync(path.join(dir, 'index.html')).size, 'bytes');

// ---- browser extension: same code, but scripts must be separate files ----
const ext = path.join(dir, 'extension');
fs.rmSync(ext, { recursive: true, force: true }); fs.mkdirSync(path.join(ext, 'icons'), { recursive: true });
const blocks = [...src.matchAll(/<script>\n?([\s\S]*?)<\/script>/g)];
if (blocks.length !== 5) throw new Error('expected 5 script blocks, found ' + blocks.length);
const names = ['core.js', 'qr.js', 'modules.js', 'argon.js', 'app.js'];
const bodies = [core, qr, more, argon, blocks[4][1]];
let page = src, i = 0;
page = page.replace(/<script>\n?[\s\S]*?<\/script>/g, () => '<script src="' + names[i++] + '"></script>');
names.forEach((n, k) => fs.writeFileSync(path.join(ext, n), bodies[k]));
fs.writeFileSync(path.join(ext, 'app.html'), page);
fs.writeFileSync(path.join(ext, 'popup.html'), page.replace('<html lang="en">', '<html lang="en" data-popup>'));
for (const f of ['manifest.json', 'background.js']) fs.copyFileSync(path.join(dir, 'extension-src', f), path.join(ext, f));
for (const f of fs.readdirSync(path.join(dir, 'extension-src', 'icons'))) fs.copyFileSync(path.join(dir, 'extension-src', 'icons', f), path.join(ext, 'icons', f));
const ver = (blocks[4][1].match(/APP_VERSION = '([^']+)'/) || [])[1];
const man = JSON.parse(fs.readFileSync(path.join(ext, 'manifest.json'), 'utf8'));
if (man.version !== ver) throw new Error('manifest version ' + man.version + ' does not match app version ' + ver);
if (/<script>(?!<)/.test(page.replace(/<script src="[^"]+"><\/script>/g, ''))) throw new Error('an inline script is left in the extension page');
console.log('built extension/', fs.readdirSync(ext).join(' '));
