// Inlines core.js into app.src.html to produce the single-file app (index.html).
const fs = require('fs'), path = require('path');
const dir = __dirname;
const core = fs.readFileSync(path.join(dir, 'core.js'), 'utf8').replace(/\nif \(typeof module[^\n]*\n?$/, '\n');
const src = fs.readFileSync(path.join(dir, 'app.src.html'), 'utf8');
if (!src.includes('/*__CORE__*/')) throw new Error('placeholder missing');
const argon = fs.readFileSync(path.join(dir, 'vendor', 'hash-wasm-4.12.0-argon2.umd.min.js'), 'utf8');
if (/<\/script/i.test(argon) || !src.includes('/*__ARGON__*/')) throw new Error('argon bundle problem');
const strip = f => fs.readFileSync(path.join(dir, f), 'utf8').replace(/\nif \(typeof module[^\n]*\n?$/, '\n');
const more = fs.readFileSync(path.join(dir, 'vendor', 'noble-post-quantum-0.8.2-mlkem768.min.js'), 'utf8') + '\n' + strip('sync.js') + '\n' + strip('dropbox.js') + '\n' + strip('peer.js') + '\n' + strip('files.js') + '\n' + strip('zips.js') + '\n' + strip('tools.js') + '\n' + strip('imgclean.js') + '\n' + strip('pk.js');
const qr = fs.readFileSync(path.join(dir, 'vendor', 'qrcode-generator-1.4.4.min.js'), 'utf8') + '\n' + fs.readFileSync(path.join(dir, 'vendor', 'jsqr-1.4.0.min.js'), 'utf8') + '\n' + fs.readFileSync(path.join(dir, 'vendor', 'zip.js-2.8.61-core.min.js'), 'utf8')
  // streaming SHA-256: keep a reference before the Argon2 build re-uses the same global name
  + '\n' + fs.readFileSync(path.join(dir, 'vendor', 'hash-wasm-4.12.0-sha256.umd.min.js'), 'utf8') + '\nconst HWSHA = hashwasm;'
  + '\nconst WORDS = ' + JSON.stringify(JSON.parse(fs.readFileSync(path.join(dir, 'vendor', 'eff-large-wordlist.json'), 'utf8'))) + ';';
if (/<\/script/i.test(qr) || !src.includes('/*__QR__*/')) throw new Error('qr bundle problem');
if (!src.includes('/*__MODULES__*/')) throw new Error('modules placeholder missing');
// The relay address (if any) is fixed when the app is built, so the page's security policy can name it exactly.
let relay = process.env.RELAY_URL !== undefined ? process.env.RELAY_URL : (JSON.parse(fs.readFileSync(path.join(dir, 'relay.config.json'), 'utf8')).url || '');
relay = relay.trim().replace(/\/+$/, '');
if (relay && !/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(relay)) throw new Error('relay address must look like https://name.vercel.app');
if (!src.includes('__RELAY_URL__')) throw new Error('relay placeholder missing');
let html = src.replace('__RELAY_URL__', relay).replace('/*__CORE__*/', () => core).replace('/*__ARGON__*/', () => argon).replace('/*__MODULES__*/', () => more).replace('/*__QR__*/', () => qr);
// Only the scripts that ship inside this file may run, and the page may only talk to Dropbox's API.
const hashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => "'sha256-" + require('crypto').createHash('sha256').update(m[1]).digest('base64') + "'");
const csp = "default-src 'none'; script-src " + hashes.join(' ') + " 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src blob: data:; media-src blob: mediastream:; connect-src https://api.dropboxapi.com https://content.dropboxapi.com" + (relay ? ' ' + relay : '') + "; base-uri 'none'; form-action 'none'";
if (!html.includes('__CSP__')) throw new Error('CSP placeholder missing');
html = html.replace('__CSP__', csp);
const outName = process.env.OUT || 'index.html';
fs.writeFileSync(path.join(dir, outName), html);
console.log('built ' + outName, fs.statSync(path.join(dir, outName)).size, 'bytes' + (relay ? ', relay ' + relay : ''));
