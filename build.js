// Inlines core.js into app.src.html to produce the single-file app (index.html).
const fs = require('fs'), path = require('path');
const dir = __dirname;
const core = fs.readFileSync(path.join(dir, 'core.js'), 'utf8').replace(/\nif \(typeof module[^\n]*\n?$/, '\n');
const src = fs.readFileSync(path.join(dir, 'app.src.html'), 'utf8');
if (!src.includes('/*__CORE__*/')) throw new Error('placeholder missing');
const argon = fs.readFileSync(path.join(dir, 'vendor', 'hash-wasm-4.12.0-argon2.umd.min.js'), 'utf8');
if (/<\/script/i.test(argon) || !src.includes('/*__ARGON__*/')) throw new Error('argon bundle problem');
const strip = f => fs.readFileSync(path.join(dir, f), 'utf8').replace(/\nif \(typeof module[^\n]*\n?$/, '\n');
const more = strip('sync.js') + '\n' + strip('dropbox.js');
if (!src.includes('/*__MODULES__*/')) throw new Error('modules placeholder missing');
fs.writeFileSync(path.join(dir, 'index.html'), src.replace('/*__CORE__*/', () => core).replace('/*__ARGON__*/', () => argon).replace('/*__MODULES__*/', () => more));
console.log('built index.html', fs.statSync(path.join(dir, 'index.html')).size, 'bytes');
