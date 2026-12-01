// Inlines core.js into app.src.html to produce the single-file app (index.html).
const fs = require('fs'), path = require('path');
const dir = __dirname;
const core = fs.readFileSync(path.join(dir, 'core.js'), 'utf8').replace(/\nif \(typeof module[^\n]*\n?$/, '\n');
const src = fs.readFileSync(path.join(dir, 'app.src.html'), 'utf8');
if (!src.includes('/*__CORE__*/')) throw new Error('placeholder missing');
fs.writeFileSync(path.join(dir, 'index.html'), src.replace('/*__CORE__*/', () => core));
console.log('built index.html', fs.statSync(path.join(dir, 'index.html')).size, 'bytes');
