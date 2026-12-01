// Inlines core.js into app.src.html to produce the single-file app (index.html).
const fs = require('fs'), path = require('path');
const dir = __dirname;
const core = fs.readFileSync(path.join(dir, 'core.js'), 'utf8').replace(/\nif \(typeof module[^\n]*\n?$/, '\n');
const src = fs.readFileSync(path.join(dir, 'app.src.html'), 'utf8');
if (!src.includes('/*__CORE__*/')) throw new Error('placeholder missing');
const argon = fs.readFileSync(path.join(dir, 'vendor', 'hash-wasm-4.12.0-argon2.umd.min.js'), 'utf8');
if (/<\/script/i.test(argon) || !src.includes('/*__ARGON__*/')) throw new Error('argon bundle problem');
const strip = f => fs.readFileSync(path.join(dir, f), 'utf8').replace(/\nif \(typeof module[^\n]*\n?$/, '\n');
const more = strip('sync.js') + '\n' + strip('dropbox.js') + '\n' + strip('peer.js') + '\n' + strip('files.js') + '\n' + strip('zips.js') + '\n' + strip('tools.js') + '\n' + strip('imgclean.js') + '\n' + strip('pk.js');
const qr = fs.readFileSync(path.join(dir, 'vendor', 'qrcode-generator-1.4.4.min.js'), 'utf8') + '\n' + fs.readFileSync(path.join(dir, 'vendor', 'jsqr-1.4.0.min.js'), 'utf8') + '\n' + fs.readFileSync(path.join(dir, 'vendor', 'zip.js-2.8.61-core.min.js'), 'utf8')
  // streaming SHA-256: keep a reference before the Argon2 build re-uses the same global name
  + '\n' + fs.readFileSync(path.join(dir, 'vendor', 'hash-wasm-4.12.0-sha256.umd.min.js'), 'utf8') + '\nconst HWSHA = hashwasm;'
  + '\nconst WORDS = ' + JSON.stringify(JSON.parse(fs.readFileSync(path.join(dir, 'vendor', 'eff-large-wordlist.json'), 'utf8'))) + ';';
if (/<\/script/i.test(qr) || !src.includes('/*__QR__*/')) throw new Error('qr bundle problem');
if (!src.includes('/*__MODULES__*/')) throw new Error('modules placeholder missing');
fs.writeFileSync(path.join(dir, 'index.html'), src.replace('/*__CORE__*/', () => core).replace('/*__ARGON__*/', () => argon).replace('/*__MODULES__*/', () => more).replace('/*__QR__*/', () => qr));
console.log('built index.html', fs.statSync(path.join(dir, 'index.html')).size, 'bytes');
