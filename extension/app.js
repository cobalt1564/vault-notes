'use strict';
const APP_VERSION = '0.7.0';
// When packaged as a browser extension the same code runs from the extension's own pages.
const EXT = typeof chrome !== 'undefined' && !!(chrome.runtime && chrome.runtime.id);
const POPUP = EXT && document.documentElement.hasAttribute('data-popup');
const openTab = () => { try { chrome.tabs.create({ url: chrome.runtime.getURL('app.html') }); } catch (e) {} };
// the small popup closes whenever another window takes focus, so anything that opens a file chooser, camera or sign-in page moves to a tab
function needsTab(what) { if (!POPUP) return false; toast(what + ' opens in the full view.'); setTimeout(openTab, 700); return true; }
const SNAP_MS = 5 * 60e3, TRASH_DAYS = 30, MAX_VERSIONS = 50, MAX_FILE = 50 * 1024 * 1024, BIO_PASS_DAYS = 14;
const COMMON = ['password', '123456', 'qwerty', 'letmein', 'iloveyou', 'welcome', 'admin', 'abc123'];

// ---------- tiny DOM helpers (user text only ever goes in as text, never markup) ----------
const $ = s => document.querySelector(s);
function h(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k === 'value') e.value = v;
    else if (k === 'checked') e.checked = !!v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) { if (c == null || c === false) continue; e.append(c.nodeType ? c : document.createTextNode(String(c))); }
  return e;
}
let toastT;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('on'), 4500); }
const fmtSize = n => n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB';
const fmtDate = t => new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const cleanFolder = s => String(s || '').split('/').map(x => x.trim()).filter(Boolean).join('/');
const slug = s => (s || 'vault').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'vault';

function modal(title, build, opts) {
  const sticky = opts && opts.sticky;   // sticky dialogs can only be closed by their own buttons
  return new Promise(res => {
    const root = $('#modal-root');
    const close = v => { root.replaceChildren(); res(v); };
    const box = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title }, h('h2', { text: title }), build(close));
    const back = h('div', { class: 'backdrop', onclick: e => { if (e.target === back && !sticky) close(undefined); } }, box);
    back.addEventListener('keydown', e => { if (e.key === 'Escape' && !sticky) close(undefined); });
    root.replaceChildren(back);
    const f = box.querySelector('input,select,textarea,button'); if (f) f.focus();
  });
}
const confirmBox = (title, msg, ok, danger) => modal(title, close => h('div', { class: 'stack' },
  h('p', { text: msg }),
  h('div', { class: 'row end' }, h('button', { class: 'btn', onclick: () => close(false) }, 'Cancel'),
    h('button', { class: 'btn ' + (danger ? 'danger' : 'primary'), onclick: () => close(true) }, ok))));

async function copyText(text, label) {
  try {
    await navigator.clipboard.writeText(text);
    toast((label || 'Copied') + '. The clipboard clears in 30 seconds.');
    setTimeout(() => { navigator.clipboard.writeText('').catch(() => {}); }, 30000);
  } catch (e) { toast('Copying is blocked here. Select the text and copy it by hand.'); }
}
async function saveFile(filename, blob) {
  if (window.claude && typeof window.claude.use === 'function') {       // running as a Claude artifact
    let d = null; try { d = await window.claude.use('downloads'); } catch (e) {}
    if (!d) { toast('Saving files is not available in this preview.'); return false; }
    try { await d.save({ filename, data: blob }); return true; }
    catch (e) {
      const c = e && e.code;
      toast(c === 'declined' ? 'Save cancelled.' : c === 'rejected_extension' ? 'This preview can only save common file types. The hosted app saves any file.' : 'The file could not be saved here.');
      return false;
    }
  }
  try {
    const url = URL.createObjectURL(blob), a = h('a', { href: url, download: filename });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 60000);
    return true;
  } catch (e) { toast('The file could not be saved.'); return false; }
}

// ---------- storage: IndexedDB, or memory when the browser refuses ----------
const Store = (() => {
  let db = null, mem = null;
  const rq = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const done = tx => new Promise((res, rej) => { tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error || new Error('Storage write was aborted')); });
  async function init() {
    try {
      db = await new Promise((res, rej) => {
        const r = indexedDB.open('vaultnotes', 2);
        r.onupgradeneeded = e => {
          const d = r.result; let it;
          if (e.oldVersion < 1) {
            d.createObjectStore('vaults', { keyPath: 'id' });
            it = d.createObjectStore('items', { keyPath: 'id' });
            it.createIndex('vt', ['vaultId', 'type']); it.createIndex('ref', 'ref');
          } else it = r.transaction.objectStore('items');
          if (e.oldVersion < 2) it.createIndex('sync', ['vaultId', 'mt', 'dv', 'type']);     // lists change stamps without loading contents
        };
        r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
        // an older copy of the app is open in another tab: wait for it instead of giving up on storage
        r.onblocked = () => toast('Close any other open tabs of Vault Notes so this one can finish updating.');
      });
      db.onversionchange = () => { db.close(); toast('Vault Notes was updated in another tab. Reload this one.'); };
      await rq(db.transaction('vaults').objectStore('vaults').count());
      return true;
    } catch (e) { db = null; mem = { vaults: new Map(), items: new Map() }; return false; }
  }
  const range = vid => IDBKeyRange.bound([vid, ''], [vid, '￿']);
  const api = {
    init,
    vaults: async () => db ? rq(db.transaction('vaults').objectStore('vaults').getAll()) : [...mem.vaults.values()],
    putVault: async v => { if (!db) { mem.vaults.set(v.id, v); return; } const tx = db.transaction('vaults', 'readwrite'); tx.objectStore('vaults').put(v); return done(tx); },
    delVault: async id => {
      if (!db) { mem.vaults.delete(id); for (const [k, r] of mem.items) if (r.vaultId === id) mem.items.delete(k); return; }
      const tx = db.transaction(['vaults', 'items'], 'readwrite'); tx.objectStore('vaults').delete(id);
      const keys = await rq(tx.objectStore('items').index('vt').getAllKeys(range(id)));
      for (const k of keys) tx.objectStore('items').delete(k);
      return done(tx);
    },
    items: async (vid, type) => db ? rq(db.transaction('items').objectStore('items').index('vt').getAll([vid, type])) : [...mem.items.values()].filter(r => r.vaultId === vid && r.type === type),
    allItems: async vid => db ? rq(db.transaction('items').objectStore('items').index('vt').getAll(range(vid))) : [...mem.items.values()].filter(r => r.vaultId === vid),
    byRef: async ref => db ? rq(db.transaction('items').objectStore('items').index('ref').getAll(ref)) : [...mem.items.values()].filter(r => r.ref === ref),
    get: async id => db ? rq(db.transaction('items').objectStore('items').get(id)) : mem.items.get(id),
    ids: async (vid, type) => db ? rq(db.transaction('items').objectStore('items').index('vt').getAllKeys([vid, type])) : [...mem.items.values()].filter(r => r.vaultId === vid && r.type === type).map(r => r.id),
    manifest: vid => {
      if (!db) return Promise.resolve([...mem.items.values()].filter(r => r.vaultId === vid && r.mt !== undefined).map(r => ({ id: r.id, mt: r.mt, dv: r.dv, type: r.type })));
      return new Promise((res, rej) => {
        const out = [], c = db.transaction('items').objectStore('items').index('sync').openKeyCursor(IDBKeyRange.bound([vid], [vid, []]));
        c.onerror = () => rej(c.error);
        c.onsuccess = () => { const k = c.result; if (!k) return res(out); out.push({ id: k.primaryKey, mt: k.key[1], dv: k.key[2], type: k.key[3] }); k.continue(); };
      });
    },
    putMany: async recs => { if (!db) { for (const r of recs) mem.items.set(r.id, r); return; } const tx = db.transaction('items', 'readwrite'); for (const r of recs) tx.objectStore('items').put(r); return done(tx); },
    delMany: async ids => { if (!db) { for (const i of ids) mem.items.delete(i); return; } const tx = db.transaction('items', 'readwrite'); for (const i of ids) tx.objectStore('items').delete(i); return done(tx); },
  };
  api.put = r => api.putMany([r]);
  return api;
})();

// ---------- biometric unlock via passkeys (WebAuthn PRF) ----------
const BIO_LABEL = { 'bio': 'Biometrics', 'bio+pin': 'Biometrics + PIN', 'bio+pass': 'Biometrics + passphrase' };
const Bio = {
  // passkeys only exist for web addresses: not for a file saved on the device, and not inside an embedded preview
  where() { return EXT ? 'extension' : window.self !== window.top ? 'preview' : (location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname)) ? 'web' : 'file'; },
  async available() {
    if (Bio.where() !== 'web') return false;
    try { return !!(window.PublicKeyCredential && navigator.credentials && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable()); } catch (e) { return false; }
  },
  explain(e) {
    const n = e && e.name;
    if (n === 'NotAllowedError') return new Error('The biometric check was cancelled, timed out, or is blocked on this page.');
    if (n === 'SecurityError') return new Error('Biometric unlock needs the app to be opened from its own https address.');
    if (n === 'InvalidStateError' || n === 'NotSupportedError') return new Error('This device could not create a passkey for the vault.');
    return e instanceof Error ? e : new Error('The biometric check failed.');
  },
  async enrol(v) {
    const prfSalt = VN.rand(32);
    let cred;
    try {
      cred = await navigator.credentials.create({ publicKey: {
        rp: { name: 'Vault Notes' }, user: { id: VN.rand(16), name: 'Vault: ' + v.name, displayName: 'Vault: ' + v.name },
        challenge: VN.rand(32), pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
        authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'preferred' },
        timeout: 120000, extensions: { prf: { eval: { first: prfSalt } } } } });
    } catch (e) { throw Bio.explain(e); }
    const ext = cred.getClientExtensionResults().prf;
    if (!ext || ext.enabled === false) throw new Error('This device\'s passkeys cannot hold an encryption key, so biometric unlock is not possible here. A newer browser or system version may fix it.');
    const bio = { credId: new Uint8Array(cred.rawId), prfSalt };
    const first = ext.results && ext.results.first;
    return { ...bio, prfOut: first ? new Uint8Array(first) : await Bio.prf(bio) };   // some devices need a second prompt
  },
  async prf(bio) {
    let a;
    try {
      a = await navigator.credentials.get({ publicKey: { challenge: VN.rand(32), userVerification: 'required', timeout: 120000,
        allowCredentials: [{ type: 'public-key', id: bio.credId, transports: ['internal'] }], extensions: { prf: { eval: { first: bio.prfSalt } } } } });
    } catch (e) { throw Bio.explain(e); }
    const r = a.getClientExtensionResults().prf;
    if (!r || !r.results || !r.results.first) throw new Error('Your device confirmed you but did not release the key. Use the passphrase instead.');
    return new Uint8Array(r.results.first);
  },
};

// ---------- state ----------
const S = { view: 'picker', vaults: [], durable: true, vault: null, session: null, notes: new Map(), filter: { kind: 'all' }, q: '', pane: 'list', pin: null, lastActive: Date.now(), lastSnap: new Map(), newSK: null, askSK: false, argon: false, sk: null, usePass: false, bioTries: 0, unsynced: false, syncing: false, syncTimer: null, dbx: null, pendingDbx: null, pendingPeer: null };
const E = { note: null, savedKey: null, savedJSON: null, isNew: false, timer: null, chain: Promise.resolve(), mode: 'edit' };
const contentKey = n => JSON.stringify({ ...n, updated: 0 });
const DEVICE = (() => {
  const make = () => [...VN.rand(6)].map(x => x.toString(16).padStart(2, '0')).join('');
  try { let d = localStorage.getItem('vn-device'); if (!d) { d = make(); localStorage.setItem('vn-device', d); } return d; } catch (e) { return make(); }
})();
const ctx = () => ({ store: Store, vault: S.vault, session: S.session, device: DEVICE, saveVault: () => Store.putVault(S.vault) });
const sput = rec => { S.unsynced = true; return Sync.put(ctx(), rec); };
const stomb = ids => { S.unsynced = true; return Sync.tomb(ctx(), ids); };
const touchMeta = async () => { S.unsynced = true; await Sync.touchMeta(ctx()); queueSync(1500); };

function strength(p) {
  const low = p.toLowerCase();
  if (p.length < 10) return { bits: 0, label: 'Too short. Use at least 10 characters; four or more random words is better.', ok: false };
  if (COMMON.some(c => low.includes(c))) return { bits: 10, label: 'Contains a very common password.', ok: false };
  let pool = 0; if (/[a-z]/.test(p)) pool += 26; if (/[A-Z]/.test(p)) pool += 26; if (/\d/.test(p)) pool += 10; if (/[^A-Za-z0-9]/.test(p)) pool += 32;
  let bits = Math.min(p.length, new Set(p).size * 2) * Math.log2(pool || 2);
  const words = p.trim().split(/[\s\-_.]+/).filter(w => w.length >= 3);
  if (words.length >= 2 && /^[A-Za-z\s\-_.]+$/.test(p)) bits = Math.min(bits, words.length * 12.9);
  if (bits < 40) return { bits, label: 'Too easy to guess. Add more words or characters.', ok: false };
  if (bits < 65) return { bits, label: 'Fair. Six random words would make it strong.', ok: true };
  if (bits < 90) return { bits, label: 'Good.', ok: true };
  return { bits, label: 'Strong.', ok: true };
}
const kdfLabel = k => k.alg === VN.ARGON ? 'Argon2id (' + Math.round(k.m / 1024) + ' MiB, ' + k.t + ' passes)' : 'PBKDF2-HMAC-SHA-512 (' + k.iter.toLocaleString('en') + ' rounds)';
async function initArgon() {
  try {
    if (!window.hashwasm || !window.hashwasm.argon2id) return false;
    const fn = ({ password, salt, m, t, p }) => window.hashwasm.argon2id({ password, salt, parallelism: p, iterations: t, memorySize: m, hashLength: 32, outputType: 'binary' });
    const probe = await fn({ password: new Uint8Array([1]), salt: new Uint8Array(16), m: 64, t: 1, p: 1 });   // proves WebAssembly is allowed here
    if (!probe || probe.length !== 32) return false;
    VN.setArgon2(fn); return true;
  } catch (e) { return false; }
}
function recoverySheet(v) {
  return ['VAULT NOTES RECOVERY SHEET', '==========================', '', 'Vault name:  ' + v.name, 'Created:     ' + new Date(v.created).toDateString(), '',
    'Secret Key:  ' + (S.sk || v.sk), '', v.hint ? 'Hint:        ' + v.hint : null, v.dropboxKey ? 'Dropbox app key: ' + v.dropboxKey + '   (needed to connect a new device to Dropbox sync)' : null, 'Passphrase:  ______________________________________', '             (write it by hand, or keep it somewhere separate)', '',
    'TO OPEN THIS VAULT ON A NEW DEVICE', '1. Open the Vault Notes app (a single HTML file) in any modern browser.',
    '2. Choose "Import package" and pick the backup file for this vault.', '3. Enter the Secret Key above and the passphrase.', '',
    'Nobody can recover this vault without BOTH the Secret Key and the passphrase.', 'Keep this sheet somewhere safe, away from the device.', '',
    'Technical: format v1, AES-256-GCM, key from ' + kdfLabel(v.header.kdf) + ' + HKDF with the Secret Key.'].filter(l => l !== null).join('\n');
}

// ---------- vault data operations ----------
async function persistNote(n) {
  await sput({ id: n.id, type: 'note', ref: '', ...(await VN.sealJSON(S.session, n.id, 'note', n)) });
}
async function loadVersions(noteId) {
  const out = [];
  for (const r of (await Store.byRef(noteId)).filter(r => r.type === 'ver')) {
    try { const v = await VN.openJSON(S.session, r); out.push({ id: r.id, at: v.at, note: v.note, conflict: !!v.conflict }); } catch (e) {}
  }
  return out.sort((a, b) => b.at - a.at);
}
async function gcBlobs(noteId, vers) {
  vers = vers || await loadVersions(noteId);
  const keep = new Set(); const cur = S.notes.get(noteId);
  for (const a of (cur ? cur.atts : [])) keep.add(a.id);
  for (const v of vers) for (const a of (v.note.atts || [])) keep.add(a.id);
  const dead = (await Store.byRef(noteId)).filter(r => r.type === 'blob' && !keep.has(r.id)).map(r => r.id);
  if (dead.length) await stomb(dead);
}
async function snapshot(noteId, obj) {
  const id = VN.uuid();
  await sput({ id, type: 'ver', ref: noteId, ...(await VN.sealJSON(S.session, id, 'ver', { at: Date.now(), note: obj })) });
  const vers = await loadVersions(noteId);
  if (vers.length > MAX_VERSIONS) { await stomb(vers.slice(MAX_VERSIONS).map(v => v.id)); await gcBlobs(noteId, vers.slice(0, MAX_VERSIONS)); }
}
async function purgeNote(id) {
  await stomb([id, ...(await Store.byRef(id)).map(r => r.id)]);
  S.notes.delete(id); S.lastSnap.delete(id);
}
async function loadNotes(atUnlock) {
  S.notes.clear(); let broken = 0;
  for (const r of await Store.items(S.vault.id, 'note')) {
    try { const n = await VN.openJSON(S.session, r); S.notes.set(n.id, n); } catch (e) { broken++; }
  }
  const cutoff = Date.now() - TRASH_DAYS * 864e5;
  if (atUnlock) for (const n of [...S.notes.values()]) if (n.trashedAt && n.trashedAt < cutoff) await purgeNote(n.id);
  if (broken && atUnlock) toast(broken + ' item(s) could not be decrypted and were left untouched.');
}
async function doSave() {
  const n = E.note; if (!n || !S.session) return;
  if (contentKey(n) === E.savedKey) return;
  if (!E.isNew && Date.now() - (S.lastSnap.get(n.id) || 0) > SNAP_MS) { await snapshot(n.id, JSON.parse(E.savedJSON)); S.lastSnap.set(n.id, Date.now()); }
  if (E.isNew) S.lastSnap.set(n.id, Date.now());   // a brand-new note starts collecting versions after its first few minutes
  n.updated = Date.now();
  const copy = structuredClone(n);
  await persistNote(copy);
  E.isNew = false; E.savedKey = contentKey(copy); E.savedJSON = JSON.stringify(copy); S.notes.set(copy.id, copy);
  queueSync(4000);
  setStatus(contentKey(n) === E.savedKey ? 'Saved and encrypted' : 'Editing…'); syncCounts(); renderNav(); renderList();
}
function saveCurrent() {
  clearTimeout(E.timer);
  E.chain = E.chain.then(doSave).catch(err => { setStatus('Not saved'); toast('Could not save: ' + (err && err.message || 'storage error') + '. Your text is still on screen.'); });
  return E.chain;
}
function touch() { S.lastActive = Date.now(); syncCounts(); setStatus('Editing…'); clearTimeout(E.timer); E.timer = setTimeout(saveCurrent, 1200); }
function syncCounts() {
  const n = E.note, a = $('#sum-fields'), b = $('#sum-atts'); if (!n) return;
  if (a) a.textContent = 'Sensitive fields (' + n.fields.length + ')';
  if (b) b.textContent = 'Files and photos (' + n.atts.length + ')';
}
function setStatus(t) { const s = $('#ed-status'); if (s) s.textContent = t; }

async function enterVault(vault, session, sk) {
  S.vault = vault; S.session = session; S.sk = sk || vault.sk; S.filter = { kind: 'all' }; S.q = ''; S.pane = 'list'; S.lastActive = Date.now();
  E.note = null; E.savedKey = null; E.isNew = false; S.unsynced = true; S.dbx = null;
  await Sync.migrate(ctx());
  if (S.pendingDbx && S.pendingDbx.vaultId === vault.id) {       // this vault was just added from Dropbox: keep the connection, encrypted
    const p = S.pendingDbx; S.pendingDbx = null;
    vault.sync = { ...(vault.sync || {}), dropbox: { appKey: p.appKey, tok: await VN.sealLocal(session, 'dropbox', p.refresh), last: 0, err: '' } };
    vault.dropboxKey = p.appKey; await Store.putVault(vault);
  }
  await loadNotes(true); S.view = 'app'; render();
  queueSync(300);
  if (S.pendingPeer && S.pendingPeer.vaultId === vault.id) { const p = S.pendingPeer; S.pendingPeer = null; runPeer(p.link, p.hello); }
  Keep.save();
}
async function lock(opts = {}) {
  if (S.session) await saveCurrent();
  await Keep.clear();
  $('#modal-root').replaceChildren();
  clearTimeout(S.syncTimer); S.dbx = null;
  VN.closeSession(S.session); S.session = null; S.sk = null; S.usePass = false; S.askSK = false; S.bioTries = 0; S.notes.clear(); S.lastSnap.clear(); E.note = null; E.savedJSON = null; E.savedKey = null;
  const pinOK = S.pin && S.vault && S.pin.vaultId === S.vault.id && S.pin.until > Date.now() && !opts.full;
  try { S.vaults = await Store.vaults(); } catch (e) {}
  if (!pinOK) { S.pin = null; S.vault = null; }
  else S.vault = S.vaults.find(x => x.id === S.vault.id) || S.vault;
  S.view = pinOK ? 'pin' : 'picker'; render();
  if (opts.reason) toast(opts.reason);
}
async function exportVaults(vaults) {
  const packed = [];
  for (const v of vaults) packed.push(VN.packVault(v, await Store.allItems(v.id)));
  const name = (vaults.length === 1 ? 'vault-notes-' + slug(vaults[0].name) : 'vault-notes-all') + '-' + new Date().toISOString().slice(0, 10) + '.json';
  const ok = await saveFile(name, new Blob([VN.makePackage(packed)], { type: 'application/json' }));
  if (ok) { for (const v of vaults) { v.settings = { ...v.settings, lastExport: Date.now() }; await Store.putVault(v); } toast('Package saved. It holds encrypted data only; the Secret Key is not inside.'); }
  return ok;
}
async function importPackage(file) {
  let list;
  try { list = VN.readPackage(await file.text()); } catch (e) { toast(e.message); return; }
  let added = 0;
  for (const { vault, items } of list) {
    const existing = S.vaults.find(v => v.id === vault.id);
    if (!existing) { await Store.putVault({ ...vault, sk: null, settings: { autoLock: 5 }, fmt: 1 }); await Store.putMany(items); added++; continue; }
    const choice = await modal('"' + existing.name + '" is already on this device', close => h('div', { class: 'stack' },
      h('p', { text: 'Merge brings in anything newer from the package, including deletions, and keeps whatever is newer on this device. Replace discards what is on this device for this vault.' }),
      h('div', { class: 'row end' }, h('button', { class: 'btn', onclick: () => close('skip') }, 'Skip'),
        h('button', { class: 'btn danger', onclick: () => close('replace') }, 'Replace'), h('button', { class: 'btn primary', onclick: () => close('merge') }, 'Merge'))));
    if (choice === 'merge') { await Sync.importItems(Store, vault.id, items); existing.fmt = 1; if (vault.dropboxKey && !existing.dropboxKey) existing.dropboxKey = vault.dropboxKey; await Store.putVault(existing); added++; }
    else if (choice === 'replace') { await Store.delVault(vault.id); await Store.putVault({ ...vault, sk: existing.sk, settings: existing.settings, fmt: 1, ...(existing.bio ? { bio: existing.bio } : {}) }); await Store.putMany(items); added++; }
  }
  S.vaults = await Store.vaults(); render();
  toast(added ? added + ' vault(s) imported. Open one with its Secret Key and passphrase.' : 'Nothing was imported.');
}

// ---------- screens ----------
function render() {
  const app = $('#app');
  const views = { picker: viewPicker, create: viewCreate, recovery: viewRecovery, unlock: viewUnlock, pin: viewPin, app: viewApp };
  app.replaceChildren(views[S.view]());
  if (S.view === 'app') { renderNav(); renderList(); renderEditor(); showSync(); }
}
function busy(btn, label, fn) {
  return async e => {
    if (e) e.preventDefault();
    const old = btn.textContent; btn.disabled = true; btn.textContent = label;
    try { await fn(); } catch (err) { toast(err && err.message || 'Something went wrong.'); }
    if (btn.isConnected) { btn.disabled = false; btn.textContent = old; }
  };
}
function viewPicker() {
  const fileIn = h('input', { type: 'file', id: 'import-file', accept: '.json,application/json', hidden: true, onchange: e => { const f = e.target.files[0]; e.target.value = ''; if (f) importPackage(f); } });
  const cards = S.vaults.sort((a, b) => a.created - b.created).map(v => {
    const le = v.settings && v.settings.lastExport;
    const days = le ? Math.floor((Date.now() - le) / 864e5) : null;
    return h('div', { class: 'card vault' },
      h('div', { class: 'stack', style: 'gap:.25rem' },
        h('div', { class: 'name', text: v.name }),
        h('div', { class: 'small muted' }, v.bio && v.bio.mode === 'bio+pass' ? 'Secret Key locked behind biometrics' : v.sk ? 'Secret Key saved on this device' : 'Needs its Secret Key on first open',
          v.bio ? ' · ' + BIO_LABEL[v.bio.mode] : ''),
        h('div', { class: 'small ' + (days === null || days > 14 ? 'warn' : 'muted') }, days === null ? 'No backup package saved yet' : days === 0 ? 'Backed up today' : 'Last backup ' + days + ' day' + (days === 1 ? '' : 's') + ' ago')),
      h('div', { class: 'row' },
        h('button', { class: 'btn small danger', 'data-remove': v.id, onclick: () => removeFromPicker(v) }, 'Delete'),
        h('button', { class: 'btn small', onclick: () => exportVaults([v]) }, 'Export'),
        h('button', { class: 'btn primary', 'data-open': v.id, onclick: () => { S.vault = v; S.view = (S.pin && S.pin.vaultId === v.id && S.pin.until > Date.now()) ? 'pin' : 'unlock'; render(); } }, 'Open')));
  });
  return h('main', { class: 'screen' },
    h('div', { class: 'brand' }, h('h1', { text: 'Vault Notes' }), h('span', { class: 'small muted mono', text: 'v' + APP_VERSION })),
    h('p', { class: 'muted', text: 'Notes and files are encrypted on this device before they are stored. Nothing is sent anywhere.' }),
    !S.durable && h('div', { class: 'notice', text: 'This browser is not letting the app store data, so anything you create here disappears when the page closes. Export a package before you leave.' }),
    cards.length ? cards : h('div', { class: 'card' }, h('h2', { text: 'No vaults on this device yet' }),
      h('p', { class: 'muted', text: 'A vault is a locked container with its own passphrase and Secret Key. Most people start with one for everyday notes.' })),
    h('div', { class: 'row' },
      h('button', { class: 'btn primary', id: 'new-vault', onclick: () => { S.view = 'create'; render(); } }, 'Create a vault'),
      h('button', { class: 'btn', onclick: () => { if (!needsTab('Importing a package')) fileIn.click(); } }, 'Import package'),
      h('button', { class: 'btn', id: 'add-dropbox', onclick: addFromDropbox }, 'Add from Dropbox'),
      h('button', { class: 'btn', id: 'add-peer', onclick: receiveVault }, 'Receive from another device'),
      POPUP && h('button', { class: 'btn', id: 'full-view', onclick: openTab }, 'Open full view'),
      S.vaults.length > 1 && h('button', { class: 'btn', onclick: () => exportVaults(S.vaults) }, 'Export all vaults')),
    fileIn,
    h('p', { class: 'small muted', text: 'A browser can clear stored data. Save a backup package regularly and keep each vault\'s recovery sheet somewhere safe.' }),
    h('p', { class: 'small muted', id: 'kdf-note', text: S.argon ? 'New vaults are protected with Argon2id.' : 'Argon2id cannot run on this page, so new vaults use PBKDF2 and Argon2id vaults cannot be opened here.' }));
}
function viewCreate() {
  const name = h('input', { id: 'cv-name', maxlength: 60, placeholder: 'Personal', autocomplete: 'off' });
  const p1 = h('input', { id: 'cv-pass', type: 'password', autocomplete: 'new-password' });
  const p2 = h('input', { id: 'cv-pass2', type: 'password', autocomplete: 'new-password' });
  const hintIn = h('input', { id: 'cv-hint', maxlength: 120, autocomplete: 'off', placeholder: 'Optional' });
  const bar = h('i'), hint = h('div', { class: 'small muted', text: 'Six or more random words works well.' });
  const btn = h('button', { class: 'btn primary', type: 'submit', id: 'cv-go' }, 'Create vault');
  p1.addEventListener('input', () => { const s = strength(p1.value); bar.style.width = Math.min(100, s.bits) + '%'; bar.style.background = !s.ok ? 'var(--bad)' : s.bits < 65 ? 'var(--warn)' : 'var(--good)'; hint.textContent = s.label; });
  const form = h('form', { class: 'card' },
    h('label', {}, 'Vault name (visible before unlocking)', name),
    h('label', {}, 'Passphrase (spaces are allowed and count)', p1), h('div', { class: 'meter' }, bar), hint,
    h('label', {}, 'Passphrase again', p2),
    h('label', {}, 'Hint (optional)', hintIn),
    h('p', { class: 'small muted', text: 'The hint is shown on the unlock screen and is not encrypted. Anyone using this device can read it, so make it a reminder only you understand.' }),
    h('div', { class: 'row end' }, h('button', { class: 'btn', type: 'button', onclick: () => { S.view = 'picker'; render(); } }, 'Cancel'), btn));
  form.addEventListener('submit', busy(btn, 'Creating…', async () => {
    const nm = name.value.trim() || 'Personal';
    if (!strength(p1.value).ok) throw new Error('Choose a stronger passphrase first.');
    if (p1.value !== p2.value) throw new Error('The two passphrases do not match.');
    const ht = hintIn.value.trim();
    if (ht && ht.toLowerCase().includes(p1.value.toLowerCase())) throw new Error('The hint must not contain the passphrase itself.');
    const { vault, session } = await VN.createVault(nm, p1.value);
    vault.hint = ht;
    await Store.putVault(vault); S.vaults = await Store.vaults();
    try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch (e) {}
    S.vault = S.vaults.find(x => x.id === vault.id) || vault; S.session = session; S.view = 'recovery'; render();
  }));
  return h('main', { class: 'screen' }, h('h1', { text: 'Create a vault' }),
    h('p', { class: 'muted', text: 'You will need this passphrase every time. It cannot be reset, so pick one you can remember or write down.' }), form);
}
function viewRecovery() {
  const v = S.vault;
  const go = h('button', { class: 'btn primary', id: 'rc-go', disabled: true, onclick: () => enterVault(v, S.session) }, 'Open my vault');
  const chk = h('input', { type: 'checkbox', id: 'rc-chk', onchange: e => { go.disabled = !e.target.checked; } });
  return h('main', { class: 'screen' }, h('h1', { text: 'Save your Secret Key' }),
    h('p', { class: 'muted', text: 'This key was just generated on this device. Together with your passphrase it unlocks "' + v.name + '". You will need it to open the vault on any other device or to restore a backup.' }),
    h('div', { class: 'card' }, h('div', { class: 'sk', id: 'rc-sk', text: v.sk }),
      h('div', { class: 'row' }, h('button', { class: 'btn', onclick: () => copyText(S.sk || v.sk, 'Secret Key copied') }, 'Copy key'),
        h('button', { class: 'btn', onclick: () => saveFile('vault-notes-recovery-' + slug(v.name) + '.txt', new Blob([recoverySheet(v)], { type: 'text/plain' })) }, 'Save recovery sheet'))),
    h('div', { class: 'notice', text: 'If you lose this key and this device, the vault cannot be recovered by anyone. Print the sheet or store it in a second safe place.' }),
    h('label', { class: 'check', for: 'rc-chk' }, chk, 'I have saved my Secret Key somewhere other than this device.'),
    h('div', { class: 'row end' }, go));
}
function bioReady(v) {
  return !!v.bio && v.bio.mode !== 'bio+pass' && !S.usePass && Date.now() - (v.bio.lastPass || 0) < BIO_PASS_DAYS * 864e5;
}
function viewUnlock() {
  const v = S.vault, strict = !!v.bio && v.bio.mode === 'bio+pass';
  const back = h('button', { class: 'btn', type: 'button', onclick: () => { if (S.pendingPeer) { S.pendingPeer.link.close(); S.pendingPeer = null; } S.pendingDbx = null; S.vault = null; S.askSK = false; S.usePass = false; S.view = 'picker'; render(); } }, 'Back');
  if (bioReady(v)) {
    const pin = v.bio.mode === 'bio+pin' && h('input', { id: 'ul-pin', type: 'password', inputmode: 'numeric', autocomplete: 'off', maxlength: 12 });
    const btn = h('button', { class: 'btn primary', type: 'submit', id: 'ul-bio' }, 'Unlock with biometrics');
    const form = h('form', { class: 'card' }, pin && h('label', {}, 'PIN', pin),
      h('p', { class: 'small muted', text: 'Your device will ask for your face, fingerprint or screen lock.' }),
      h('div', { class: 'row end' }, back, btn),
      h('p', { class: 'small muted' }, h('button', { class: 'link', type: 'button', id: 'ul-usepass', onclick: () => { S.usePass = true; render(); } }, 'Use the passphrase instead')));
    form.addEventListener('submit', busy(btn, 'Waiting for your device…', async () => {
      if (pin && !/^\d{6,12}$/.test(pin.value)) throw new Error('Enter your 6 to 12 digit PIN.');
      const prf = await Bio.prf(v.bio);
      let session;
      try { session = await VN.bioUnwrapMK(v.id, v.bio, prf, pin ? pin.value : null); }
      catch (e) {
        if (pin) { pin.value = ''; if (++S.bioTries >= 5) { S.usePass = true; S.bioTries = 0; render(); throw new Error('Too many wrong PINs. Enter the passphrase.'); } }
        throw e;
      }
      S.bioTries = 0; await enterVault(v, session, v.sk);
    }));
    setTimeout(() => (pin || btn).focus(), 0);
    return h('main', { class: 'screen' }, h('h1', { text: 'Unlock "' + v.name + '"' }), form);
  }
  const due = !!v.bio && !strict && !S.usePass;     // biometrics are set up, but the passphrase is due
  const pass = h('input', { id: 'ul-pass', type: 'password', autocomplete: 'current-password' });
  const sk = ((!v.sk && !strict) || S.askSK) && h('input', { id: 'ul-sk', class: 'mono', placeholder: 'V1-XXXXX-XXXXX-XXXXX-XXXXX-XXXXX-X', autocomplete: 'off', autocapitalize: 'characters', spellcheck: 'false' });
  const btn = h('button', { class: 'btn primary', type: 'submit', id: 'ul-go' }, 'Unlock');
  const form = h('form', { class: 'card' },
    due && h('p', { class: 'small', id: 'ul-due', text: 'The passphrase is asked for every ' + BIO_PASS_DAYS + ' days. Biometric unlock resumes after this.' }),
    sk && h('label', {}, strict ? 'Secret Key (from your recovery sheet)' : 'Secret Key (needed once on this device)', sk),
    h('label', {}, 'Passphrase', pass),
    v.hint && h('p', { class: 'small', id: 'ul-hint' }, h('span', { class: 'muted', text: 'Hint: ' }), v.hint),
    strict && !sk && h('p', { class: 'small muted', text: 'After the passphrase, your device will ask for your face, fingerprint or screen lock.' }),
    h('div', { class: 'row end' }, back, btn),
    !sk && h('p', { class: 'small muted' }, strict ? 'Biometrics not working? ' : 'Restored a backup made with a different Secret Key? ',
      h('button', { class: 'link', type: 'button', id: 'ul-othersk', onclick: () => { S.askSK = true; render(); } }, strict ? 'Enter the Secret Key instead' : 'Enter that key')));
  form.addEventListener('submit', busy(btn, 'Unlocking…', async () => {
    let skStr = sk ? sk.value : v.sk;
    if (!sk && strict) skStr = await VN.bioUnwrapSK(v.id, v.bio.skBox, await Bio.prf(v.bio));
    const session = await VN.openVault(v, pass.value, skStr);
    skStr = VN.skEncode(VN.skDecode(skStr));
    if (sk && !strict) v.sk = skStr;
    if (v.bio) v.bio.lastPass = Date.now();
    if ((sk && !strict) || v.bio) await Store.putVault(v);
    await enterVault(v, session, skStr);
  }));
  setTimeout(() => (sk || pass).focus(), 0);
  return h('main', { class: 'screen' }, h('h1', { text: 'Unlock "' + v.name + '"' }), form);
}
function viewPin() {
  const v = S.vault;
  const pin = h('input', { id: 'pin-in', type: 'password', inputmode: 'numeric', autocomplete: 'off', maxlength: 12 });
  const btn = h('button', { class: 'btn primary', type: 'submit', id: 'pin-go' }, 'Unlock');
  const form = h('form', { class: 'card' }, h('label', {}, 'PIN', pin),
    h('div', { class: 'row end' }, h('button', { class: 'btn', type: 'button', onclick: () => { S.pin = null; S.view = 'unlock'; render(); } }, 'Use passphrase instead'), btn));
  form.addEventListener('submit', busy(btn, 'Unlocking…', async () => {
    let session;
    try { session = await VN.pinUnwrap(S.pin.wrap, pin.value); }
    catch (e) {
      S.pin.tries++;
      if (S.pin.tries >= 3) { S.pin = null; S.view = 'unlock'; render(); throw new Error('Too many wrong PINs. Enter the passphrase.'); }
      pin.value = ''; throw new Error('Wrong PIN. ' + (3 - S.pin.tries) + ' attempt(s) left.');
    }
    S.pin.tries = 0; await enterVault(v, session, S.pin.sk);
  }));
  setTimeout(() => pin.focus(), 0);
  return h('main', { class: 'screen' }, h('h1', { text: '"' + v.name + '" is quick-locked' }),
    h('p', { class: 'muted', text: 'Enter the PIN you set for this session. Closing the page ends the session and the passphrase is needed again.' }), form);
}
function viewApp() {
  return h('div', { class: 'app', id: 'shell', 'data-pane': S.pane },
    h('header', { class: 'top' },
      h('span', { class: 'vname', text: S.vault.name }),
      h('input', { type: 'search', id: 'search', placeholder: 'Search notes', 'aria-label': 'Search notes', value: S.q, oninput: e => { S.q = e.target.value; renderList(); } }),
      h('button', { class: 'btn primary', id: 'new-note', onclick: newNote }, 'New note'),
      h('button', { class: 'btn small', id: 'sync-btn', hidden: true, title: 'Sync now', onclick: () => syncNow(true) }, 'Sync'),
      h('button', { class: 'btn', id: 'settings', onclick: openSettings }, 'Settings'),
      POPUP && h('button', { class: 'btn small', id: 'full-view', title: 'Open in a tab', onclick: openTab }, 'Full view'),
      h('button', { class: 'btn', id: 'lock', onclick: () => lock() }, 'Lock')),
    h('div', { class: 'panes' }, h('nav', { class: 'nav', id: 'nav', 'aria-label': 'Folders and tags' }), h('div', { class: 'list', id: 'list' }), h('section', { class: 'editor', id: 'editor' })));
}
const live = () => [...S.notes.values()].filter(n => !n.trashedAt);
function visibleNotes() {
  const f = S.filter, q = S.q.trim().toLowerCase();
  let ns = f.kind === 'trash' ? [...S.notes.values()].filter(n => n.trashedAt) : live();
  if (f.kind === 'folder') ns = ns.filter(n => n.folder === f.value || n.folder.startsWith(f.value + '/'));
  if (f.kind === 'tag') ns = ns.filter(n => n.tags.includes(f.value));
  if (q) ns = ns.filter(n => [n.title, n.body, n.folder, n.tags.join(' '), n.fields.map(x => x.label).join(' '), n.atts.map(a => a.name).join(' ')].join('\n').toLowerCase().includes(q));
  return ns.sort((a, b) => b.updated - a.updated);
}
function renderNav() {
  const nav = $('#nav'); if (!nav) return;
  const ns = live(), folders = new Map(), tags = new Map();
  for (const n of ns) {
    if (n.folder) { const parts = n.folder.split('/'); for (let i = 1; i <= parts.length; i++) { const p = parts.slice(0, i).join('/'); folders.set(p, (folders.get(p) || 0) + 1); } }
    for (const t of n.tags) tags.set(t, (tags.get(t) || 0) + 1);
  }
  const btn = (label, count, f, indent) => h('button', { 'aria-current': String(S.filter.kind === f.kind && S.filter.value === f.value), style: indent ? 'padding-left:' + (0.5 + indent * 0.8) + 'rem' : null,
    onclick: () => { S.filter = f; renderNav(); renderList(); } }, h('span', { text: label }), h('span', { class: 'count', text: count }));
  const trash = [...S.notes.values()].filter(n => n.trashedAt).length;
  nav.replaceChildren(...[
    btn('All notes', ns.length, { kind: 'all' }),
    folders.size ? h('h3', { text: 'Folders' }) : null,
    [...folders.keys()].sort().map(p => btn(matchMedia('(max-width:860px)').matches ? p : p.split('/').pop(), folders.get(p), { kind: 'folder', value: p }, p.split('/').length - 1)),
    tags.size ? h('h3', { text: 'Tags' }) : null,
    [...tags.keys()].sort().map(t => btn('#' + t, tags.get(t), { kind: 'tag', value: t })),
    h('h3', { text: 'Bin' }), btn('Trash', trash, { kind: 'trash' })].flat().filter(Boolean));
}
function renderList() {
  const list = $('#list'); if (!list) return;
  const ns = visibleNotes();
  if (!ns.length) {
    list.replaceChildren(h('div', { class: 'empty' }, S.q ? 'No notes match that search.' : S.filter.kind === 'trash' ? 'Trash is empty. Deleted notes stay here for ' + TRASH_DAYS + ' days.' : S.notes.size ? 'No notes here yet.' : 'This vault is empty. Choose "New note" to write your first one.'));
    return;
  }
  list.replaceChildren(...ns.map(n => h('button', { class: 'item', 'data-id': n.id, 'aria-current': String(!!E.note && E.note.id === n.id), onclick: () => openNote(n.id) },
    h('span', { class: 't', text: n.title || 'Untitled' }),
    h('span', { class: 's', text: n.body.split('\n').find(l => l.trim()) || (n.fields.length ? n.fields.length + ' sensitive field(s)' : 'No text') }),
    h('span', { class: 'm' }, h('span', { text: [n.folder, n.tags.map(t => '#' + t).join(' '), n.atts.length ? n.atts.length + ' file' + (n.atts.length > 1 ? 's' : '') : ''].filter(Boolean).join(' · ') }), h('span', { text: fmtDate(n.updated) })))));
}
async function openNote(id) {
  await saveCurrent();
  const n = structuredClone(S.notes.get(id)); if (!n) return;
  E.note = n; E.savedKey = contentKey(n); E.savedJSON = JSON.stringify(n); E.isNew = false; E.mode = 'edit';
  S.pane = 'editor'; $('#shell').dataset.pane = 'editor'; renderEditor(); renderList();
}
async function newNote() {
  await saveCurrent();
  const now = Date.now();
  const n = { id: VN.uuid(), title: '', body: '', folder: S.filter.kind === 'folder' ? S.filter.value : '', tags: S.filter.kind === 'tag' ? [S.filter.value] : [], fields: [], atts: [], created: now, updated: now, trashedAt: null };
  if (S.filter.kind === 'trash') { S.filter = { kind: 'all' }; renderNav(); }
  E.note = n; E.savedKey = contentKey(n); E.savedJSON = null; E.isNew = true; E.mode = 'edit';
  S.pane = 'editor'; $('#shell').dataset.pane = 'editor'; renderEditor(); renderList();
  const t = $('#ed-title'); if (t) t.focus();
}
async function closeEditor() { await saveCurrent(); E.note = null; S.pane = 'list'; $('#shell').dataset.pane = 'list'; renderEditor(); renderNav(); renderList(); }

function renderRead(n) {
  const out = h('div', { class: 'read', id: 'ed-read' });
  const lines = n.body.split('\n');
  lines.forEach((line, i) => {
    let m;
    if ((m = line.match(/^\s*[-*] \[( |x|X)\] (.*)$/))) {
      const on = m[1] !== ' ';
      out.append(h('label', { class: 'todo' + (on ? ' done' : ''), for: 'todo-' + i }, h('input', { type: 'checkbox', id: 'todo-' + i, checked: on, onchange: () => {
        lines[i] = line.replace(/\[( |x|X)\]/, on ? '[ ]' : '[x]'); n.body = lines.join('\n'); touch(); $('#ed-read').replaceWith(renderRead(n));
      } }), h('span', { text: m[2] })));
    } else if ((m = line.match(/^(#{1,3}) (.*)$/))) out.append(h(m[1].length === 1 ? 'h2' : 'h3', { text: m[2] }));
    else if ((m = line.match(/^\s*[-*] (.*)$/))) out.append(h('div', { class: 'li', text: '• ' + m[1] }));
    else if (line.trim()) out.append(h('p', { text: line }));
    else out.append(h('div', { style: 'height:.4rem' }));
  });
  if (!n.body.trim()) out.append(h('p', { class: 'muted', text: 'No text yet. Switch to Edit to write. Lines starting with "- [ ]" become tick boxes.' }));
  return out;
}
function renderFields(n) {
  const box = h('div', { class: 'stack', id: 'ed-fields' });
  n.fields.forEach((f, i) => {
    const val = h('input', { id: 'fv-' + i, type: 'password', class: 'mono', value: f.value, placeholder: 'Value', autocomplete: 'off', 'aria-label': 'Value', oninput: e => { f.value = e.target.value; touch(); } });
    box.append(h('div', { class: 'frow' },
      h('input', { id: 'fl-' + i, value: f.label, placeholder: 'Label, e.g. Bank PIN', 'aria-label': 'Label', autocomplete: 'off', oninput: e => { f.label = e.target.value; touch(); } }), val,
      h('div', { class: 'row' },
        h('button', { class: 'btn small', onclick: e => { const show = val.type === 'password'; val.type = show ? 'text' : 'password'; e.target.textContent = show ? 'Hide' : 'Show'; } }, 'Show'),
        h('button', { class: 'btn small', onclick: () => copyText(f.value) }, 'Copy'),
        h('button', { class: 'btn small danger', onclick: () => { n.fields.splice(i, 1); touch(); $('#ed-fields').replaceWith(renderFields(n)); } }, 'Remove'))));
  });
  box.append(h('div', {}, h('button', { class: 'btn small', id: 'add-field', onclick: () => { n.fields.push({ label: '', value: '' }); touch(); $('#ed-fields').replaceWith(renderFields(n)); const l = $('#fl-' + (n.fields.length - 1)); if (l) l.focus(); } }, 'Add a field')));
  return box;
}
async function openAttachment(a) {
  try {
    const rec = await Store.get(a.id); if (!rec || rec.type !== 'blob') throw new Error('This file is no longer in the vault. It may have been removed on another device.');
    const blob = new Blob([await VN.openItem(S.session, rec)], { type: a.mime });
    const isImg = /^image\/(png|jpeg|gif|webp|avif)$/.test(a.mime);
    const url = isImg ? URL.createObjectURL(blob) : null;
    await modal(a.name, close => h('div', { class: 'stack' },
      isImg ? h('img', { src: url, alt: a.name }) : h('p', { class: 'muted', text: fmtSize(a.size) + ' · ' + a.mime + '. Save it to open it in another app. The saved copy is not encrypted.' }),
      h('div', { class: 'row end' }, h('button', { class: 'btn', onclick: () => close() }, 'Close'), h('button', { class: 'btn primary', onclick: () => saveFile(a.name, blob) }, 'Save a copy'))));
    if (url) URL.revokeObjectURL(url);
  } catch (e) { toast(e.message || 'Could not open the file.'); }
}
function renderAtts(n) {
  const box = h('div', { class: 'stack', id: 'ed-atts', style: 'gap:.3rem' });
  for (const a of n.atts) box.append(h('div', { class: 'arow' },
    h('div', {}, h('div', { class: 'n', text: a.name }), h('div', { class: 'small muted', text: fmtSize(a.size) })),
    h('div', { class: 'row' }, h('button', { class: 'btn small', onclick: () => openAttachment(a) }, 'Open'),
      h('button', { class: 'btn small danger', onclick: async () => { n.atts = n.atts.filter(x => x.id !== a.id); await saveCurrent(); await gcBlobs(n.id); $('#ed-atts').replaceWith(renderAtts(n)); } }, 'Remove'))));
  const input = h('input', { type: 'file', id: 'att-file', multiple: true, hidden: true, onchange: async e => {
    const files = [...e.target.files]; e.target.value = '';
    for (const f of files) {
      if (f.size > MAX_FILE) { toast(f.name + ' is over ' + fmtSize(MAX_FILE) + ' and was skipped.'); continue; }
      try {
        setStatus('Encrypting ' + f.name + '…');
        const id = VN.uuid(), bytes = new Uint8Array(await f.arrayBuffer());
        await sput({ id, type: 'blob', ref: n.id, ...(await VN.sealItem(S.session, id, 'blob', bytes)) });
        n.atts.push({ id, name: f.name, mime: f.type || 'application/octet-stream', size: f.size });
      } catch (err) { toast('Could not store ' + f.name + '. The device may be out of space.'); }
    }
    await saveCurrent(); if ($('#ed-atts')) $('#ed-atts').replaceWith(renderAtts(n));
  } });
  box.append(h('div', { style: 'margin-top:.4rem' }, h('button', { class: 'btn small', onclick: () => { if (!needsTab('Adding files')) input.click(); } }, 'Add files or photos'), input));
  return box;
}
function renderEditor() {
  const ed = $('#editor'); if (!ed) return;
  const n = E.note;
  if (!n) { ed.replaceChildren(h('div', { class: 'empty' }, 'Select a note, or choose "New note".')); return; }
  const back = h('button', { class: 'btn small backonly', id: 'ed-back', onclick: closeEditor }, '← Notes');
  const bar = h('div', { class: 'ebar' }, back, h('span', { class: 'status', id: 'ed-status', text: E.isNew ? 'New note' : 'Saved and encrypted' }));
  if (n.trashedAt) bar.append(
    h('button', { class: 'btn small', id: 'ed-restore', onclick: async () => { n.trashedAt = null; await saveCurrent(); S.filter = { kind: 'all' }; renderNav(); renderList(); renderEditor(); toast('Note restored.'); } }, 'Restore'),
    h('button', { class: 'btn small danger', id: 'ed-purge', onclick: async () => {
      if (!await confirmBox('Delete permanently?', 'This removes the note, its files and all of its history from this device. It cannot be undone.', 'Delete permanently', true)) return;
      E.note = null; await purgeNote(n.id); S.pane = 'list'; $('#shell').dataset.pane = 'list'; renderNav(); renderList(); renderEditor();
    } }, 'Delete permanently'));
  else bar.append(
    h('button', { class: 'btn small', id: 'ed-mode', onclick: async () => { E.mode = E.mode === 'edit' ? 'read' : 'edit'; renderEditor(); } }, E.mode === 'edit' ? 'Read' : 'Edit'),
    h('button', { class: 'btn small', id: 'ed-history', onclick: () => openHistory(n) }, 'History'),
    h('button', { class: 'btn small', id: 'ed-trash', onclick: async () => {
      if (E.isNew && contentKey(n) === E.savedKey) { E.note = null; }
      else { n.trashedAt = Date.now(); await saveCurrent(); E.note = null; toast('Moved to Trash. It stays there for ' + TRASH_DAYS + ' days.'); }
      S.pane = 'list'; $('#shell').dataset.pane = 'list'; renderNav(); renderList(); renderEditor();
    } }, 'Move to Trash'));
  const folders = [...new Set(live().map(x => x.folder).filter(Boolean))].sort();
  const body = E.mode === 'read' && !n.trashedAt ? renderRead(n)
    : h('textarea', { id: 'ed-body', placeholder: 'Write here. "- [ ] item" makes a tick box, "# Title" a heading.', 'aria-label': 'Note text', value: n.body, oninput: e => { n.body = e.target.value; touch(); } });
  ed.replaceChildren(bar, h('div', { class: 'ebody' },
    h('input', { id: 'ed-title', placeholder: 'Title', 'aria-label': 'Title', value: n.title, autocomplete: 'off', oninput: e => { n.title = e.target.value; touch(); } }),
    h('div', { class: 'meta' },
      h('label', {}, 'Folder (use / for subfolders)', h('input', { id: 'ed-folder', list: 'folder-list', value: n.folder, placeholder: 'e.g. Home/Bills', autocomplete: 'off', oninput: e => { n.folder = cleanFolder(e.target.value); touch(); } })),
      h('label', {}, 'Tags (comma separated)', h('input', { id: 'ed-tags', value: n.tags.join(', '), placeholder: 'e.g. tax, 2026', autocomplete: 'off', oninput: e => { n.tags = [...new Set(e.target.value.split(',').map(t => t.trim().replace(/^#/, '')).filter(Boolean))]; touch(); } }))),
    h('datalist', { id: 'folder-list' }, folders.map(f => h('option', { value: f }))),
    body,
    h('details', { open: n.fields.length > 0 }, h('summary', { id: 'sum-fields', text: 'Sensitive fields (' + n.fields.length + ')' }), renderFields(n)),
    h('details', { open: n.atts.length > 0 }, h('summary', { id: 'sum-atts', text: 'Files and photos (' + n.atts.length + ')' }), renderAtts(n)),
    h('p', { class: 'small muted', text: 'Created ' + fmtDate(n.created) + (E.isNew ? '' : ' · last changed ' + fmtDate(n.updated)) })));
}
async function openHistory(n) {
  await saveCurrent();
  const vers = await loadVersions(n.id);
  const picked = await modal('History of "' + (n.title || 'Untitled') + '"', close => {
    if (!vers.length) return h('div', { class: 'stack' }, h('p', { class: 'muted', text: 'No earlier versions yet. The app keeps the previous version each time you come back and change a note, up to ' + MAX_VERSIONS + ' versions.' }), h('div', { class: 'row end' }, h('button', { class: 'btn', onclick: () => close() }, 'Close')));
    let sel = vers[0];
    const pre = h('pre'), list = h('div', { class: 'vlist' });
    const restore = h('button', { class: 'btn primary', id: 'hist-restore', onclick: () => close(sel) }, 'Restore this version');
    const show = () => {
      pre.textContent = (sel.note.title || 'Untitled') + '\n\n' + (sel.note.body || '(no text)') + (sel.note.fields.length ? '\n\n' + sel.note.fields.length + ' sensitive field(s)' : '') + (sel.note.atts.length ? '\n' + sel.note.atts.length + ' file(s): ' + sel.note.atts.map(a => a.name).join(', ') : '');
      list.replaceChildren(...vers.map(v => h('button', { class: 'btn small', 'aria-current': String(v === sel), onclick: () => { sel = v; show(); } }, (v.conflict ? 'Changed on another device, kept from ' : 'Saved state replaced on ') + fmtDate(v.at))));
    };
    show();
    return h('div', { class: 'stack' }, list, pre, h('div', { class: 'row end' }, h('button', { class: 'btn', onclick: () => close() }, 'Close'), restore));
  });
  if (!picked) return;
  await snapshot(n.id, JSON.parse(E.savedJSON)); S.lastSnap.set(n.id, Date.now());
  const restored = { ...structuredClone(picked.note), id: n.id, created: n.created, trashedAt: null };
  E.note = restored; await saveCurrent(); renderEditor(); toast('Version restored. The one you replaced is in History.');
}

// ---------- settings ----------
function warnBox(title, points, okLabel) {
  return modal(title, close => h('div', { class: 'stack' },
    h('div', { class: 'notice' }, h('ul', { style: 'margin:0;padding-left:1.1rem;display:grid;gap:.35rem' }, points.map(t => h('li', { text: t })))),
    h('div', { class: 'row end' }, h('button', { class: 'btn', id: 'warn-cancel', onclick: () => close(false) }, 'Cancel'),
      h('button', { class: 'btn danger', id: 'warn-ok', onclick: () => close(true) }, okLabel))));
}
async function askPassphrase(title, note) {
  return modal(title, close => {
    const p = h('input', { id: 'ask-pass', type: 'password', autocomplete: 'current-password' });
    const f = h('form', { class: 'stack' }, note && h('p', { class: 'muted', text: note }), h('label', {}, 'Passphrase', p),
      h('div', { class: 'row end' }, h('button', { class: 'btn', type: 'button', onclick: () => close() }, 'Cancel'), h('button', { class: 'btn primary', type: 'submit' }, 'Continue')));
    f.addEventListener('submit', e => { e.preventDefault(); close(p.value); });
    return f;
  });
}
async function verifyPassphrase(title, note) {
  const p = await askPassphrase(title, note); if (p == null) return null;
  try { VN.closeSession(await VN.openVault(S.vault, p, S.sk)); return p; } catch (e) { toast('That passphrase is not right.'); return null; }
}
async function openSettings() {
  await saveCurrent();
  const v = S.vault;
  let est = ''; try { const e = await navigator.storage.estimate(); est = 'This site is using ' + fmtSize(e.usage || 0) + ' of about ' + fmtSize(e.quota || 0) + ' allowed by the browser.'; } catch (e) {}
  const act = await modal('Settings for "' + v.name + '"', close => {
    const sel = h('select', { id: 'set-autolock', onchange: async e => { v.settings = { ...v.settings, autoLock: +e.target.value }; await Store.putVault(v); toast('Auto-lock updated.'); } },
      [1, 5, 15, 60].map(m => h('option', { value: m, selected: (v.settings.autoLock || 5) === m }, m === 60 ? '1 hour' : m + ' minute' + (m > 1 ? 's' : ''))));
    const b = (id, label, cls) => h('button', { class: 'btn ' + (cls || ''), id: 'set-' + id, onclick: () => close(id) }, label);
    return h('div', { class: 'stack' },
      h('label', {}, 'Lock automatically after no activity for', sel),
      h('h3', { text: 'Unlocking' }),
      h('div', { class: 'row' }, b('pin', S.pin ? 'Change quick-lock PIN' : 'Set a quick-lock PIN'), S.pin && b('pinoff', 'Remove PIN'), b('pass', 'Change passphrase'), b('hint', v.hint ? 'Edit hint' : 'Add a hint')),
      h('div', { class: 'row' }, b('bio', v.bio ? 'Biometric unlock: ' + BIO_LABEL[v.bio.mode] : 'Set up biometric unlock')),
      h('p', { class: 'small muted', text: 'A PIN only re-opens the vault during this session after a quick lock. Three wrong attempts, 12 hours, or closing the page all bring back the passphrase.' }),
      v.header.kdf.alg !== VN.ARGON && h('div', { class: 'stack', style: 'gap:.4rem' },
        h('p', { class: 'small ' + (S.argon ? 'warn' : 'muted'), text: S.argon ? 'This vault uses the older passphrase protection (PBKDF2). Argon2id makes passphrase guessing much more expensive.' : 'This page cannot run Argon2id, so the vault stays on PBKDF2 here.' }),
        S.argon && h('div', { class: 'row' }, b('kdf', 'Upgrade to Argon2id'))),
      h('h3', { text: 'Sync' }),
      v.sync && v.sync.dropbox
        ? h('div', { class: 'stack', style: 'gap:.4rem' },
            h('p', { class: 'small ' + (v.sync.dropbox.err ? 'bad' : 'muted'), id: 'set-syncstate', text: v.sync.dropbox.err ? 'Dropbox sync problem: ' + v.sync.dropbox.err : v.sync.dropbox.last ? 'Dropbox: last synced ' + fmtDate(v.sync.dropbox.last) + '.' : 'Dropbox is connected. Not synced yet.' }),
            h('div', { class: 'row' }, b('syncnow', 'Sync now'), b('dbxkey', 'Show Dropbox app key'), b('dbxoff', 'Disconnect Dropbox')))
        : h('div', { class: 'stack', style: 'gap:.4rem' },
            h('p', { class: 'small muted', text: 'Sync keeps this vault the same on your devices through a Dropbox folder. Only encrypted data is sent; the passphrase and Secret Key never are.' }),
            h('div', { class: 'row' }, b('dbxon', 'Connect Dropbox'))),
      h('div', { class: 'stack', style: 'gap:.4rem' },
        h('p', { class: 'small muted', text: 'Or bring two devices on the same WiFi into step directly, with nothing stored anywhere else.' }),
        h('div', { class: 'row' }, b('peer', 'Sync with another device'))),
      h('h3', { text: 'Recovery and backup' }),
      h('div', { class: 'row' }, b('sk', 'Show Secret Key'), b('newsk', 'Change Secret Key'), b('export', 'Export backup package')),
      h('h3', { text: 'Vault' }),
      h('div', { class: 'row' }, b('rename', 'Rename'), b('delete', 'Delete vault', 'danger')),
      h('p', { class: 'small muted', text: est }),
      h('p', { class: 'small muted mono', id: 'set-about', text: 'Vault Notes v' + APP_VERSION + ' · format v' + v.header.v + ' · AES-256-GCM · ' + kdfLabel(v.header.kdf) }),
      h('div', { class: 'row end' }, h('button', { class: 'btn primary', onclick: () => close() }, 'Done')));
  });
  if (act === 'export') return exportVaults([v]);
  if (act === 'pinoff') { S.pin = null; return toast('PIN removed.'); }
  if (act === 'pin') {
    const pin = await modal('Set a quick-lock PIN', close => {
      const p = h('input', { id: 'pin-new', type: 'password', inputmode: 'numeric', autocomplete: 'off', maxlength: 12 });
      const f = h('form', { class: 'stack' }, h('label', {}, 'PIN (6 to 12 digits)', p), h('div', { class: 'row end' }, h('button', { class: 'btn', type: 'button', onclick: () => close() }, 'Cancel'), h('button', { class: 'btn primary', type: 'submit' }, 'Set PIN')));
      f.addEventListener('submit', e => { e.preventDefault(); if (!/^\d{6,12}$/.test(p.value)) return toast('Use 6 to 12 digits.'); close(p.value); });
      return f;
    });
    if (!pin) return;
    S.pin = { vaultId: v.id, wrap: await VN.pinWrap(S.session, pin), sk: S.sk, tries: 0, until: Date.now() + 12 * 36e5 };
    return toast('PIN set for this session. "Lock" now asks for the PIN.');
  }
  if (act === 'pass') {
    if (!await warnBox('Change the passphrase?', [
      'The current passphrase stops opening this vault on this device as soon as you confirm.',
      'There is no reset. If you forget the new passphrase, the notes cannot be recovered by anyone.',
      'Backup packages you saved earlier still open with the old passphrase, so keep a record of it or replace those backups.',
      'Other devices keep using the old passphrase until you import a fresh package there.'], 'Continue')) return;
    const cur = await verifyPassphrase('Current passphrase'); if (!cur) return;
    const np = await modal('New passphrase', close => {
      const a = h('input', { id: 'np-1', type: 'password', autocomplete: 'new-password' }), b2 = h('input', { id: 'np-2', type: 'password', autocomplete: 'new-password' });
      const ok = h('input', { type: 'checkbox', id: 'np-ok' });
      const f = h('form', { class: 'stack' }, h('label', {}, 'New passphrase (spaces are allowed and count)', a), h('label', {}, 'New passphrase again', b2),
        h('label', { class: 'check', for: 'np-ok' }, ok, 'I have recorded the new passphrase somewhere safe, or I am sure I will remember it.'),
        h('div', { class: 'row end' }, h('button', { class: 'btn', type: 'button', onclick: () => close() }, 'Cancel'), h('button', { class: 'btn danger', type: 'submit' }, 'Change passphrase')));
      f.addEventListener('submit', e => { e.preventDefault(); const s = strength(a.value); if (!s.ok) return toast(s.label); if (a.value !== b2.value) return toast('The two passphrases do not match.');
        if (v.hint && v.hint.toLowerCase().includes(a.value.toLowerCase())) return toast('Your hint contains this passphrase. Change the hint first.');
        if (!ok.checked) return toast('Tick the box to confirm you have recorded the new passphrase.'); close(a.value); });
      return f;
    });
    if (!np) return;
    v.header = await VN.changePassphrase({ ...v, sk: S.sk }, S.session, np); await Store.putVault(v); await touchMeta();
    return toast('Passphrase changed. Export a fresh backup package now.');
  }
  if (act === 'syncnow') return syncNow(true);
  if (act === 'peer') { await saveCurrent(); const link = await pairDialog(); return link ? runPeer(link) : undefined; }
  if (act === 'dbxon') return connectDropbox(v);
  if (act === 'dbxkey') return modal('Dropbox app key', close => h('div', { class: 'stack' }, h('div', { class: 'sk', id: 'dbx-key-val', text: v.sync.dropbox.appKey }),
    h('p', { class: 'small muted', text: 'Needed when you connect another device. It is also printed on this vault\'s recovery sheet and carried in backup packages. It is not a password.' }),
    h('div', { class: 'row end' }, h('button', { class: 'btn', onclick: () => copyText(v.sync.dropbox.appKey, 'App key copied') }, 'Copy'), h('button', { class: 'btn primary', onclick: () => close() }, 'Done'))));
  if (act === 'dbxoff') {
    if (!await confirmBox('Disconnect Dropbox?', 'This device stops syncing this vault. The notes stay here, and the encrypted copy in your Dropbox folder is left as it is.', 'Disconnect', true)) return;
    delete v.sync.dropbox; if (v.sync.base) delete v.sync.base.dropbox; S.dbx = null; await Store.putVault(v); showSync(); return toast('Dropbox disconnected on this device.');
  }
  if (act === 'kdf') {
    if (!await warnBox('Upgrade this vault to Argon2id?', [
      'Your passphrase, Secret Key and notes all stay the same. Only the way the passphrase is turned into a key changes.',
      'Unlocking takes about a second longer, more on older phones.',
      'Every device that opens this vault needs Vault Notes 0.4.0 or later. Earlier copies of the app cannot open it afterwards.',
      'Backup packages saved earlier keep the old protection, so export a fresh package afterwards.'], 'Continue')) return;
    const cur = await verifyPassphrase('Enter the passphrase', 'Needed to re-lock the vault with Argon2id.'); if (!cur) return;
    toast('Upgrading…');
    v.header = await VN.upgradeKdf({ ...v, sk: S.sk }, S.session, cur); await Store.putVault(v); await touchMeta();
    return toast('Upgraded to Argon2id. Export a fresh backup package now.');
  }
  if (act === 'bio') {
    if (!await Bio.available()) return modal('Biometric unlock is not available here', close => h('div', { class: 'stack' },
      h('p', { id: 'bio-why', text: Bio.where() === 'file' ? 'This copy of the app is running from a file saved on the device. Face and fingerprint unlock work through a passkey, and a device can only attach a passkey to a web address, so it cannot be set up here.'
        : Bio.where() === 'extension' ? 'Face and fingerprint unlock are not available in the browser extension yet. While Chrome stays open, the vault stays unlocked for your auto-lock time, so you are not asked for the passphrase on every click.'
        : Bio.where() === 'preview' ? 'This copy is running inside a preview, where passkeys are switched off. Face and fingerprint unlock work through a passkey, so it cannot be set up here.'
        : 'This browser or device does not offer a built-in face, fingerprint or screen-lock check to web pages.' }),
      h('p', { class: 'muted', text: 'The passphrase and the quick-lock PIN work as normal. Biometric unlock becomes available when the same file is opened from an https address.' }),
      h('div', { class: 'row end' }, h('button', { class: 'btn primary', onclick: () => close() }, 'Close'))));
    if (!await verifyPassphrase('Confirm it is you', 'Changing how this vault unlocks needs the passphrase.')) return;
    const cur = v.bio ? v.bio.mode : 'off';
    const pick = await modal('Biometric unlock for "' + v.name + '"', close => {
      const opt = (id, val, title, text) => h('label', { class: 'check', for: 'bio-m-' + id }, h('input', { type: 'radio', name: 'bio-mode', id: 'bio-m-' + id, value: val, checked: cur === val }),
        h('span', {}, h('strong', { text: title }), h('br'), h('span', { class: 'small muted', text: text })));
      const pin = h('input', { id: 'bio-pin', type: 'password', inputmode: 'numeric', autocomplete: 'off', maxlength: 12, placeholder: 'Only for Biometrics + PIN' });
      const f = h('form', { class: 'stack' },
        opt('bio', 'bio', 'Biometrics only', 'Quickest. Face, fingerprint or screen lock opens the vault.'),
        opt('pin', 'bio+pin', 'Biometrics + PIN', 'Both are needed. The PIN is useless without this device, so it cannot be guessed from a copy of the storage.'),
        opt('pass', 'bio+pass', 'Biometrics + passphrase', 'Strictest. The Secret Key is locked behind biometrics and the passphrase is needed every time.'),
        opt('off', 'off', 'Off', 'Passphrase only.'),
        h('label', {}, 'PIN (6 to 12 digits)', pin),
        h('p', { class: 'small muted', text: 'The passphrase always works as a fallback, and the first two options ask for it every ' + BIO_PASS_DAYS + ' days.' }),
        h('div', { class: 'notice', text: 'Saving will make your device offer to create a passkey called "Vault: ' + v.name + '". That is expected: the passkey is how the device releases the key after your face or fingerprint. It is not a login and is never sent anywhere. Each device is set up separately.' }),
        h('div', { class: 'row end' }, h('button', { class: 'btn', type: 'button', onclick: () => close() }, 'Cancel'), h('button', { class: 'btn primary', type: 'submit', id: 'bio-save' }, 'Save')));
      f.addEventListener('submit', async e => {
        e.preventDefault();
        const mode = (f.querySelector('input[name=bio-mode]:checked') || {}).value;
        if (!mode) return toast('Choose an option.');
        if (mode === 'bio+pin' && !/^\d{6,12}$/.test(pin.value)) return toast('Use 6 to 12 digits for the PIN.');
        if (mode === 'off') return close({ mode });
        const btn = $('#bio-save'); btn.disabled = true; btn.textContent = 'Waiting for your device…';
        try { close({ mode, pin: pin.value, en: await Bio.enrol(v) }); }       // called straight from the tap, as browsers require
        catch (err) { toast(err.message); if (btn.isConnected) { btn.disabled = false; btn.textContent = 'Save'; } }
      });
      return f;
    });
    if (!pick) return;
    const wasStrict = v.bio && v.bio.mode === 'bio+pass';
    if (pick.mode === 'off') {
      if (!v.bio) return;
      if (wasStrict) v.sk = S.sk;
      delete v.bio; await Store.putVault(v);
      return toast('Biometric unlock turned off. You can delete the passkey "Vault: ' + v.name + '" in your device\'s password settings.');
    }
    const base = { credId: pick.en.credId, prfSalt: pick.en.prfSalt, lastPass: Date.now() };
    if (pick.mode === 'bio+pass') { v.bio = { ...base, mode: 'bio+pass', skBox: await VN.bioWrapSK(v.id, pick.en.prfOut, S.sk) }; v.sk = null; }
    else { const w = await VN.bioWrapMK(S.session, pick.en.prfOut, pick.mode === 'bio+pin' ? pick.pin : null); v.bio = { ...base, mode: w.mode, box: w.box, pinSalt: w.pinSalt }; if (wasStrict) v.sk = S.sk; }
    await Store.putVault(v);
    return toast('Biometric unlock is on: ' + BIO_LABEL[v.bio.mode] + '.');
  }
  if (act === 'hint') {
    const ht = await modal('Passphrase hint', close => {
      const i = h('input', { id: 'hint-in', value: v.hint || '', maxlength: 120, autocomplete: 'off' });
      const f = h('form', { class: 'stack' }, h('label', {}, 'Hint (leave empty to remove it)', i),
        h('p', { class: 'small muted', text: 'Shown on the unlock screen and not encrypted. Never put the passphrase itself here.' }),
        h('div', { class: 'row end' }, h('button', { class: 'btn', type: 'button', onclick: () => close() }, 'Cancel'), h('button', { class: 'btn primary', type: 'submit' }, 'Save hint')));
      f.addEventListener('submit', e => { e.preventDefault(); close({ text: i.value.trim() }); });
      return f;
    });
    if (!ht) return;
    v.hint = ht.text; await Store.putVault(v); await touchMeta(); return toast(ht.text ? 'Hint saved.' : 'Hint removed.');
  }
  if (act === 'newsk') {
    if (!await warnBox('Change the Secret Key?', [
      'A new Secret Key is generated and the current one stops opening this vault on this device.',
      'Your printed recovery sheet becomes out of date. You will need to save the new one before you can continue.',
      'Backup packages you saved earlier still need the OLD key, so keep it with them or replace those backups.',
      'Other devices keep using the old key until you import a fresh package there and enter the new key.'], 'Continue')) return;
    const cur = await verifyPassphrase('Enter the passphrase', 'Needed to lock the vault with the new Secret Key.'); if (!cur) return;
    const nk = await VN.changeSecretKey({ ...v, sk: S.sk }, S.session, cur);
    const wasStrict = v.bio && v.bio.mode === 'bio+pass';
    if (wasStrict) delete v.bio;       // the old key was the one locked behind biometrics
    v.header = nk.header; v.sk = nk.sk; S.sk = nk.sk; await Store.putVault(v); await touchMeta();
    if (wasStrict) toast('Biometric unlock was turned off because it guarded the old key. Set it up again in Settings.');
    return modal('New Secret Key for "' + v.name + '"', close => h('div', { class: 'stack' }, h('div', { class: 'sk', id: 'newsk-val', text: v.sk }),
      h('div', { class: 'notice', text: 'Save this now and destroy the old recovery sheet. Backup packages made before this moment still need the old key, so export a fresh package too.' }),
      h('label', { class: 'check', for: 'newsk-ok' }, h('input', { type: 'checkbox', id: 'newsk-ok', onchange: e => { $('#newsk-done').disabled = !e.target.checked; } }), 'I have saved the new Secret Key somewhere other than this device.'),
      h('div', { class: 'row end' }, h('button', { class: 'btn', onclick: () => copyText(S.sk || v.sk, 'Secret Key copied') }, 'Copy key'),
        h('button', { class: 'btn', onclick: () => saveFile('vault-notes-recovery-' + slug(v.name) + '.txt', new Blob([recoverySheet(v)], { type: 'text/plain' })) }, 'Save recovery sheet'),
        h('button', { class: 'btn primary', id: 'newsk-done', disabled: true, onclick: () => close() }, 'Done'))), { sticky: true });
  }
  if (act === 'sk') {
    if (!await verifyPassphrase('Confirm it is you', 'Enter the passphrase to show the Secret Key.')) return;
    return modal('Secret Key for "' + v.name + '"', close => h('div', { class: 'stack' }, h('div', { class: 'sk', id: 'sk-val', text: S.sk }),
      h('div', { class: 'row end' }, h('button', { class: 'btn', onclick: () => copyText(S.sk || v.sk, 'Secret Key copied') }, 'Copy key'),
        h('button', { class: 'btn', onclick: () => saveFile('vault-notes-recovery-' + slug(v.name) + '.txt', new Blob([recoverySheet(v)], { type: 'text/plain' })) }, 'Save recovery sheet'),
        h('button', { class: 'btn primary', onclick: () => close() }, 'Done'))));
  }
  if (act === 'rename') {
    const nm = await modal('Rename vault', close => {
      const i = h('input', { id: 'rn-name', value: v.name, maxlength: 60 });
      const f = h('form', { class: 'stack' }, h('label', {}, 'Vault name', i), h('div', { class: 'row end' }, h('button', { class: 'btn', type: 'button', onclick: () => close() }, 'Cancel'), h('button', { class: 'btn primary', type: 'submit' }, 'Rename')));
      f.addEventListener('submit', e => { e.preventDefault(); close(i.value.trim()); });
      return f;
    });
    if (!nm) return;
    v.name = nm; await Store.putVault(v); await touchMeta(); const el = document.querySelector('.vname'); if (el) el.textContent = nm; return;
  }
  if (act === 'delete') {
    if (!await confirmDeleteVault(v)) return;
    await Store.delVault(v.id); S.pin = null; await lock({ full: true, reason: 'Vault deleted from this device.' });
  }
}
// Asks for the vault's name before deleting. Works from the first screen too, without unlocking.
async function confirmDeleteVault(v) {
  const le = v.settings && v.settings.lastExport;
  const typed = await modal('Delete "' + v.name + '" from this device?', close => {
    const i = h('input', { id: 'del-name', autocomplete: 'off' });
    const f = h('form', { class: 'stack' },
      h('p', { text: 'Every note, file and version in this vault is removed from this device. This cannot be undone.' }),
      h('div', { class: 'notice', id: 'del-backup', text: le ? 'Last backup package saved ' + fmtDate(le) + '. Anything changed since then will be lost.' : 'No backup package has been saved from this device. Without one, the contents are gone for good.' }),
      h('label', {}, 'Type the vault name to confirm', i),
      h('div', { class: 'row end' }, h('button', { class: 'btn', type: 'button', onclick: () => close() }, 'Cancel'),
        h('button', { class: 'btn', type: 'button', id: 'del-export', onclick: () => exportVaults([v]) }, 'Export backup first'),
        h('button', { class: 'btn danger', type: 'submit', id: 'del-go' }, 'Delete vault')));
    f.addEventListener('submit', e => { e.preventDefault(); close(i.value.trim()); });
    return f;
  });
  if (typed == null) return false;
  if (typed !== v.name) { toast('The name did not match, so nothing was deleted.'); return false; }
  return true;
}
async function removeFromPicker(v) {
  if (!await confirmDeleteVault(v)) return;
  await Store.delVault(v.id); if (S.pin && S.pin.vaultId === v.id) S.pin = null;
  S.vaults = await Store.vaults(); render(); toast('"' + v.name + '" was deleted from this device.');
}

// ---------- extension only: stay unlocked between openings ----------
// The unlocked key is held in the browser's session storage for extensions, which lives in memory only,
// is never written to disk, and is cleared when the auto-lock time passes or the browser closes.
const Keep = {
  last: 0,
  async save() {
    if (!EXT || !S.session) return;
    const until = Date.now() + ((S.vault.settings && S.vault.settings.autoLock) || 5) * 60e3;
    try { await chrome.storage.session.set({ vn: { vaultId: S.vault.id, mk: VN.b64(S.session.mk), sk: S.sk, until } }); chrome.alarms.create('vn-lock', { when: until + 1000 }); Keep.last = Date.now(); } catch (e) {}
  },
  async clear() { if (!EXT) return; try { await chrome.storage.session.remove('vn'); await chrome.alarms.clear('vn-lock'); } catch (e) {} },
  async resume() {
    if (!EXT) return false;
    try {
      const { vn } = await chrome.storage.session.get('vn');
      if (!vn) return false;
      const v = S.vaults.find(x => x.id === vn.vaultId);
      if (!v || vn.until < Date.now()) { await Keep.clear(); return false; }
      await enterVault(v, await VN.resumeSession(v.id, VN.unb64(vn.mk)), vn.sk);
      return true;
    } catch (e) { await Keep.clear(); return false; }
  },
};

// ---------- sync ----------
function showSync() {
  const b = $('#sync-btn'); if (!b || !S.vault) return;
  const d = S.vault.sync && S.vault.sync.dropbox;
  b.hidden = !d; if (!d) return;
  b.textContent = S.syncing ? 'Syncing…' : d.err ? 'Sync problem' : d.last ? 'Synced' : 'Sync';
  b.classList.toggle('danger', !!d.err && !S.syncing);
  b.title = d.err || (d.last ? 'Last synced ' + fmtDate(d.last) + '. Tap to sync now.' : 'Tap to sync now.');
}
function queueSync(ms) {
  if (!S.session || !(S.vault.sync && S.vault.sync.dropbox)) return;
  clearTimeout(S.syncTimer); S.syncTimer = setTimeout(() => syncNow(false), ms);
}
async function dropboxClient() {
  const d = S.vault.sync.dropbox;
  if (!S.dbx || S.dbx.vaultId !== S.vault.id) S.dbx = { vaultId: S.vault.id, client: Dropbox.client(d.appKey, await VN.openLocal(S.session, 'dropbox', d.tok)) };
  return S.dbx.client;
}
// After another device's changes arrive: refresh what is on screen without disturbing typing.
async function afterPull(st) {
  const openId = E.note && E.note.id, dirty = !!E.note && contentKey(E.note) !== E.savedKey;
  await loadNotes(false);
  if (st.metaChanged) { const el = document.querySelector('.vname'); if (el) el.textContent = S.vault.name; }
  if (openId && !E.isNew) {
    const cur = S.notes.get(openId);
    if (!cur) { if (!dirty) { E.note = null; S.pane = 'list'; const sh = $('#shell'); if (sh) sh.dataset.pane = 'list'; renderEditor(); toast('The note you had open was deleted on another device.'); } }
    else if (st.changedIds.includes(openId)) {
      E.savedKey = contentKey(cur); E.savedJSON = JSON.stringify(cur);
      if (!dirty) { E.note = structuredClone(cur); renderEditor(); }
      else S.lastSnap.delete(openId);          // you kept typing: the other device's text goes into History on your next save
    }
  }
  renderNav(); renderList();
}
async function syncNow(manual) {
  const v = S.vault, session = S.session;
  if (!session || !(v.sync && v.sync.dropbox)) return;
  if (S.syncing) { if (manual) toast('Already syncing.'); return; }
  S.syncing = true; showSync();
  const d = v.sync.dropbox;
  try {
    await saveCurrent();
    const remote = (await dropboxClient()).remote(v.id);
    // cheap check first: if nothing changed here and the folder is as we left it, there is nothing to do
    const rev = await remote.peekRev();
    let st = { pulled: 0, pushed: 0, conflicts: 0, rejected: 0, removed: 0, changedIds: [] };
    if (S.unsynced || !rev || rev !== d.rev) {
      S.unsynced = false;
      try { st = await Sync.runFiles({ store: Store, vault: v, session, device: DEVICE, saveVault: () => Store.putVault(v) }, remote, 'dropbox'); }
      catch (e) { S.unsynced = true; throw e; }
      d.rev = await remote.peekRev();
    }
    d.last = Date.now(); d.err = ''; await Store.putVault(v);
    if (S.session === session && (st.pulled || st.conflicts || st.metaChanged)) await afterPull(st);
    if (manual) toast(st.pulled || st.pushed ? 'Synced: ' + st.pulled + ' received, ' + st.pushed + ' sent' + (st.conflicts ? ', ' + st.conflicts + ' kept in History' : '') + '.' : 'Already up to date.');
    if (st.rejected) toast(st.rejected + ' item(s) in the Dropbox folder failed their integrity check and were ignored.');
  } catch (e) {
    d.err = (e && e.message) || 'Sync failed.'; try { await Store.putVault(v); } catch (x) {}
    if (manual) toast(d.err);
  } finally {
    S.syncing = false; if (S.session === session) { showSync(); if (S.unsynced && !d.err) queueSync(3000); }
  }
}
// Sign in to Dropbox with the "copy this code" flow. Resolves to { appKey, refresh, first } or undefined.
function dropboxSignIn(suggestedKey) {
  return modal('Connect Dropbox', close => {
    let pending = null, savedKey = suggestedKey || ''; try { savedKey = savedKey || localStorage.getItem('vn-dbx-key') || ''; } catch (e) {}
    const key = h('input', { id: 'dbx-key', class: 'mono', value: savedKey, autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false', placeholder: 'e.g. a1b2c3d4e5f6g7h' });
    const link = h('a', { class: 'btn', id: 'dbx-open', target: '_blank', rel: 'noopener', href: '#' }, 'Open Dropbox to approve');
    const code = h('input', { id: 'dbx-code', class: 'mono', autocomplete: 'off', autocapitalize: 'none', spellcheck: 'false' });
    const go = h('button', { class: 'btn primary', type: 'submit', id: 'dbx-go' }, 'Connect');
    const prep = async () => { const k = key.value.trim(); if (!/^[a-z0-9]{8,40}$/i.test(k)) { pending = null; link.href = '#'; return; } pending = { key: k, ...(await Dropbox.begin(k)) }; link.href = pending.url; };
    key.addEventListener('input', prep); prep();
    link.addEventListener('click', e => { if (!pending) { e.preventDefault(); toast('Enter the app key first.'); } });
    const f = h('form', { class: 'stack' },
      h('label', {}, '1. Dropbox app key', key),
      h('details', {}, h('summary', { text: 'How to get an app key (one time)' }), h('div', { class: 'stack small', style: 'gap:.3rem' },
        h('p', { text: 'At dropbox.com/developers/apps choose Create app, then Scoped access, then App folder, and name it.' }),
        h('p', { text: 'On its Permissions tab tick files.metadata.read, files.content.read and files.content.write, and press Submit.' }),
        h('p', { text: 'The App key is on the Settings tab. Leave the App secret alone; it is never used here.' }))),
      h('div', {}, h('div', { class: 'small muted', text: '2. Approve access on Dropbox, then copy the code it shows' }), link),
      h('label', {}, '3. Paste the code from Dropbox', code),
      h('p', { class: 'small muted', text: 'The app can only reach its own folder in your Dropbox, and only encrypted data is stored there.' }),
      h('div', { class: 'row end' }, h('button', { class: 'btn', type: 'button', onclick: () => close() }, 'Cancel'), go));
    f.addEventListener('submit', busy(go, 'Connecting…', async () => {
      if (!pending) throw new Error('Enter the app key first.');
      if (!code.value.trim()) throw new Error('Paste the code Dropbox showed you.');
      const first = await Dropbox.finish(pending.key, pending.verifier, code.value);
      if (!first.refresh_token) throw new Error('Dropbox did not provide a lasting sign-in. Try again from step 2.');
      try { localStorage.setItem('vn-dbx-key', pending.key); } catch (e) {}
      close({ appKey: pending.key, refresh: first.refresh_token, first });
    }));
    return f;
  });
}
async function connectDropbox(v) {
  if (needsTab('Connecting Dropbox')) return;
  const r = await dropboxSignIn(v.dropboxKey); if (!r) return;
  v.sync = { ...(v.sync || {}), dropbox: { appKey: r.appKey, tok: await VN.sealLocal(S.session, 'dropbox', r.refresh), last: 0, err: '' } };
  v.dropboxKey = r.appKey; await Store.putVault(v);
  S.dbx = { vaultId: v.id, client: Dropbox.client(r.appKey, r.refresh, r.first) }; S.unsynced = true;
  showSync(); toast('Dropbox connected. Syncing…'); await syncNow(true);
}
// From the first screen: bring a vault that already syncs to Dropbox onto this device.
async function addFromDropbox() {
  if (needsTab('Connecting Dropbox')) return;
  const r = await dropboxSignIn(); if (!r) return;
  const client = Dropbox.client(r.appKey, r.refresh, r.first);
  let found = [];
  try {
    for (const name of await client.folders()) {
      if (S.vaults.some(v => v.id === name)) continue;
      const { index } = await client.remote(name).readIndex();
      if (index && index.format === 'vaultnotes-sync' && index.vaultId === name && index.meta) found.push({ id: name, meta: index.meta });
    }
  } catch (e) { return toast(e.message); }
  if (!found.length) return toast('No vaults were found in that Dropbox folder that are not already on this device.');
  const pick = found.length === 1 ? found[0] : await modal('Which vault?', close => h('div', { class: 'stack' },
    found.map(f => h('button', { class: 'btn', onclick: () => close(f) }, String(f.meta.name || 'Unnamed vault'))),
    h('div', { class: 'row end' }, h('button', { class: 'btn', onclick: () => close() }, 'Cancel'))));
  if (!pick) return;
  let rec; try { rec = VN.metaIn(pick.id, pick.meta); } catch (e) { return toast('That folder could not be read as a vault.'); }
  const vault = { ...rec, sk: null, settings: { autoLock: 5 }, fmt: 2, dropboxKey: r.appKey };
  await Store.putVault(vault); S.vaults = await Store.vaults();
  S.pendingDbx = { vaultId: vault.id, appKey: r.appKey, refresh: r.refresh };
  S.vault = S.vaults.find(x => x.id === vault.id); S.askSK = false; S.view = 'unlock'; render();
  toast('Found "' + vault.name + '". Enter its Secret Key and passphrase to finish.');
}

// ---------- device-to-device sync ----------
function drawQR(canvas, text) {
  const qr = qrcode(0, 'L'); qr.addData(text, 'Byte'); qr.make();
  const n = qr.getModuleCount(), m = 4, s = Math.max(3, Math.floor(460 / (n + 2 * m)));
  canvas.width = canvas.height = (n + 2 * m) * s;
  const g = canvas.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, canvas.width, canvas.height); g.fillStyle = '#000';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) g.fillRect((c + m) * s, (r + m) * s, s, s);
}
function decodeQR(img) { const fn = (typeof jsQR === 'function') ? jsQR : jsQR.default; const r = fn(img.data, img.width, img.height); return r ? r.data : null; }
// Walks two devices through exchanging pairing codes. Resolves to an open link, or undefined if cancelled.
function pairDialog() {
  if (needsTab('Pairing devices')) return Promise.resolve(undefined);
  if (!Peer.supported()) { toast('This browser cannot make direct connections to other devices.'); return Promise.resolve(undefined); }
  let cleanup = [];
  const stopAll = () => { for (const f of cleanup.splice(0)) { try { f(); } catch (e) {} } };
  return modal('Connect to another device', close => {
    const box = h('div', { class: 'stack', id: 'pair-box' });
    const codeView = code => {
      const cv = h('canvas', { id: 'pair-qr', role: 'img', 'aria-label': 'Pairing code as a QR code', style: 'width:min(100%,460px);height:auto;justify-self:center;border-radius:8px;image-rendering:pixelated' });
      try { drawQR(cv, code); } catch (e) { cv.hidden = true; }
      return h('div', { class: 'stack', style: 'gap:.4rem' }, cv,
        h('textarea', { id: 'pair-code', class: 'mono small', readonly: true, rows: 3, 'aria-label': 'Pairing code as text', value: code }),
        h('div', {}, h('button', { class: 'btn small', type: 'button', onclick: () => copyText(code, 'Code copied') }, 'Copy code')));
    };
    const reader = (label, onCode) => {
      const input = h('textarea', { id: 'pair-in', class: 'mono small', rows: 3, placeholder: 'Or paste the code here', 'aria-label': label });
      const video = h('video', { id: 'pair-video', playsinline: true, muted: true, hidden: true, style: 'width:100%;border-radius:8px;background:#000' });
      const use = h('button', { class: 'btn primary', type: 'button', id: 'pair-use' }, 'Use this code');
      let stopCam = () => {};
      const run = busy(use, 'Connecting…', async () => { stopCam(); if (!input.value.trim()) throw new Error('Scan or paste a code first.'); await onCode(input.value); });
      use.addEventListener('click', run);
      const scan = h('button', { class: 'btn', type: 'button', id: 'pair-scan', onclick: async () => {
        try {
          const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
          video.srcObject = stream; video.hidden = false; await video.play();
          const cv = document.createElement('canvas'), g = cv.getContext('2d', { willReadFrequently: true }); let on = true, last = 0;
          stopCam = () => { on = false; stream.getTracks().forEach(t => t.stop()); video.hidden = true; }; cleanup.push(stopCam);
          const tick = t => {
            if (!on) return;
            if (video.videoWidth && t - last > 150) {
              last = t; cv.width = video.videoWidth; cv.height = video.videoHeight; g.drawImage(video, 0, 0);
              let r = null; try { r = decodeQR(g.getImageData(0, 0, cv.width, cv.height)); } catch (e) {}
              if (r && /^VN[01]/.test(r)) { input.value = r; run(); return; }
            }
            requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        } catch (e) { toast('The camera cannot be used here. Paste the code instead.'); }
      } }, 'Scan with camera');
      return h('div', { class: 'stack', style: 'gap:.4rem' }, video, input, h('div', { class: 'row' }, scan, use));
    };
    const cancel = () => h('div', { class: 'row end' }, h('button', { class: 'btn', type: 'button', id: 'pair-cancel', onclick: () => { stopAll(); close(); } }, 'Cancel'));
    const showOffer = async () => {
      const o = await Peer.offer(); cleanup.push(o.cancel);
      box.replaceChildren(h('p', { text: '1. On the other device choose "Read a code", then scan or copy this:' }), codeView(o.code),
        h('p', { text: '2. The other device will show a reply code. Scan or paste it here:' }),
        reader('Reply code', async reply => { const link = await o.accept(reply); cleanup = cleanup.filter(f => f !== o.cancel); stopAll(); close(link); }), cancel());
    };
    const readOffer = () => {
      box.replaceChildren(h('p', { text: 'Scan or paste the code shown on the device that chose "Show a code":' }),
        reader('First code', async code => {
          const a = await Peer.answer(code); cleanup.push(a.cancel);
          box.replaceChildren(h('p', { text: 'Now show this reply code to the first device:' }), codeView(a.code), h('p', { class: 'muted', id: 'pair-wait', text: 'Waiting for the other device…' }), cancel());
          a.link.then(link => { cleanup = cleanup.filter(f => f !== a.cancel); stopAll(); close(link); }, e => { toast(e.message); stopAll(); close(); });
        }), cancel());
    };
    box.replaceChildren(
      h('p', { text: 'Open the app on both devices, on the same WiFi. Choose "Show a code" on one and "Read a code" on the other.' }),
      h('div', { class: 'row' },
        h('button', { class: 'btn primary', type: 'button', id: 'pair-show', onclick: e => busy(e.target, 'Preparing…', showOffer)() }, 'Show a code'),
        h('button', { class: 'btn primary', type: 'button', id: 'pair-read', onclick: readOffer }, 'Read a code')),
      h('p', { class: 'small muted', text: 'The devices connect straight to each other. Only encrypted data crosses, and the Secret Key and passphrase never do.' }), cancel());
    return box;
  }, { sticky: true });
}
async function runPeer(link, hello) {
  const session = S.session;
  toast('Connected. Comparing the two copies…');
  try {
    const st = await Peer.exchange(ctx(), link, hello);
    if (S.session === session) { if (st.pulled || st.conflicts || st.metaChanged) await afterPull(st); S.unsynced = true; queueSync(1000); }
    await modal('The two devices are in step', close => h('div', { class: 'stack' },
      h('p', { id: 'peer-result', text: st.pulled + ' item(s) received and ' + st.pushed + ' sent.' + (st.conflicts ? ' ' + st.conflicts + ' note(s) had been changed on both devices; the earlier versions are in History.' : '') + (st.rejected ? ' ' + st.rejected + ' item(s) failed their integrity check and were ignored.' : '') }),
      h('div', { class: 'row end' }, h('button', { class: 'btn primary', id: 'peer-done', onclick: () => close() }, 'Done'))));
  } catch (e) { toast((e && e.message) || 'The sync did not finish.'); }
  finally { link.close(); }
}
// From the first screen: receive a vault from another device, or bring a locked one up to date.
async function receiveVault() {
  const link = await pairDialog(); if (!link) return;
  try {
    const hello = await Promise.race([link.next('hello'), new Promise((_, rej) => setTimeout(() => rej(new Error('The other device did not start a sync. Choose "Sync with another device" in its vault settings.')), 60000))]);
    if (!/^[0-9a-f-]{36}$/.test(String(hello.vaultId))) throw new Error('The other device sent something unexpected.');
    let v = S.vaults.find(x => x.id === hello.vaultId);
    if (!v) {
      await Store.putVault({ ...VN.metaIn(hello.vaultId, hello.meta), sk: null, settings: { autoLock: 5 }, fmt: 2 });
      S.vaults = await Store.vaults(); v = S.vaults.find(x => x.id === hello.vaultId);
    }
    S.pendingPeer = { vaultId: v.id, link, hello }; S.vault = v; S.askSK = false; S.usePass = false; S.view = 'unlock'; render();
    toast('Connected. Unlock "' + v.name + '" to receive it.');
  } catch (e) { link.close(); toast((e && e.message) || 'Could not receive the vault.'); }
}

// ---------- start ----------
for (const ev of ['pointerdown', 'keydown']) addEventListener(ev, () => { S.lastActive = Date.now(); }, true);
addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's' && S.session) { e.preventDefault(); saveCurrent(); } });
document.addEventListener('visibilitychange', () => { if (document.hidden && S.session) saveCurrent(); else if (S.session) queueSync(500); });
addEventListener('online', () => queueSync(500));
setInterval(() => { if (S.session && !document.hidden) queueSync(0); }, 60000);
setInterval(() => {
  if (S.session && Date.now() - S.lastActive > ((S.vault.settings && S.vault.settings.autoLock) || 5) * 60e3) lock({ reason: 'Locked after a period of no activity.' });
  else if (S.session && S.lastActive > Keep.last && Date.now() - Keep.last > 15000) Keep.save();      // activity pushes the extension's auto-lock time back
}, 5000);
(async () => { S.argon = await initArgon(); S.durable = await Store.init(); S.vaults = await Store.vaults(); if (!(await Keep.resume())) render(); })();
