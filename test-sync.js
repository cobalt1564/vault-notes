// Sync engine tests: several simulated devices, an in-memory "folder" standing in for Dropbox.
global.VN = require('./core.js');
const Sync = require('./sync.js');
const assert = require('assert');

function memStore() {
  const vaults = new Map(), items = new Map();
  return {
    items_: items,
    get: async id => items.get(id), put: async r => { items.set(r.id, r); }, putMany: async rs => { for (const r of rs) items.set(r.id, r); },
    delMany: async ids => { for (const i of ids) items.delete(i); },
    items: async (vid, type) => [...items.values()].filter(r => r.vaultId === vid && r.type === type),
    ids: async (vid, type) => [...items.values()].filter(r => r.vaultId === vid && r.type === type).map(r => r.id),
    byRef: async ref => [...items.values()].filter(r => r.ref === ref),
    manifest: async vid => [...items.values()].filter(r => r.vaultId === vid && r.mt !== undefined).map(r => ({ id: r.id, mt: r.mt, dv: r.dv, type: r.type })),
  };
}
function memRemote() {
  const files = new Map(); let rev = 0, failNext = 0;
  const r = {
    files, puts: 0, failWrites: n => { failNext = n; },
    readIndex: async () => files.has('index') ? { index: JSON.parse(files.get('index')), rev: String(rev) } : { index: null, rev: null },
    writeIndex: async (index, r0) => {
      if (failNext > 0) { failNext--; rev++; return false; }             // simulate another device writing first
      if ((r0 === null) !== !files.has('index') || (r0 !== null && r0 !== String(rev))) return false;
      files.set('index', JSON.stringify(index)); rev++; return true;
    },
    getFile: async n => files.get(n) || null, putFile: async (n, b) => { r.puts++; files.set(n, new Uint8Array(b)); }, delFile: async n => { files.delete(n); },
  };
  return r;
}
const fails = async (p, label) => { let ok = false; try { await p; } catch (e) { ok = true; } assert(ok, label + ' should fail'); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const PASS = 'correct horse battery staple';
  const made = await VN.createVault('Shared', PASS, { iter: 1000 });
  // a device = its own store + its own copy of the vault record + its own session
  const device = async (name, vaultRec, pass = PASS) => {
    const store = memStore(), vault = structuredClone(vaultRec);
    const session = await VN.openVault(vault, pass, made.vault.sk);
    const ctx = { store, vault, session, device: name, saveVault: async () => {} };
    const d = { ctx, store, vault,
      note: async (id, title, extra = {}) => Sync.put(ctx, { id, type: 'note', ref: '', ...(await VN.sealJSON(session, id, 'note', { id, title, atts: [], ...extra })) }),
      read: async id => { const r = await store.get(id); return r && r.type === 'note' ? (await VN.openJSON(session, r)).title : r ? r.type : undefined; },
      vers: async id => { const out = []; for (const r of await store.byRef(id)) if (r.type === 'ver') out.push((await VN.openJSON(session, r)).note.title); return out.sort(); },
      sync: remote => Sync.runFiles(ctx, remote, 'dropbox') };
    await Sync.migrate(ctx);
    return d;
  };
  const A = await device('aaaa', made.vault), remote = memRemote();

  // 1. first sync uploads; a new device joins and receives everything, including an attachment
  await A.note('n1', 'First'); await A.note('n2', 'Second');
  const blob = { id: 'b1', type: 'blob', ref: 'n1', ...(await VN.sealItem(A.ctx.session, 'b1', 'blob', new Uint8Array([1, 2, 3, 4, 5]))) };
  await Sync.put(A.ctx, blob);
  let st = await A.sync(remote);
  assert.strictEqual(st.pushed, 3); assert(remote.files.has('blob/b1'));
  assert(!remote.files.get('index').includes('First'), 'index holds no plaintext');
  const B = await device('bbbb', { ...made.vault, ...{ meta: A.vault.meta } });
  st = await B.sync(remote);
  assert.strictEqual(st.pulled, 3); assert.strictEqual(await B.read('n1'), 'First');
  assert.deepStrictEqual([...(await VN.openItem(B.ctx.session, await B.store.get('b1')))], [1, 2, 3, 4, 5]);
  st = await A.sync(remote); assert.strictEqual(st.pulled + st.pushed, 0, 'nothing to do when already in step');
  const putsBefore = remote.puts; await B.sync(remote); assert.strictEqual(remote.puts, putsBefore, 'an idle sync uploads nothing');

  // 2. a plain edit travels without creating a conflict copy
  await sleep(2); await B.note('n1', 'First, edited on B'); await B.sync(remote);
  st = await A.sync(remote);
  assert.strictEqual(await A.read('n1'), 'First, edited on B'); assert.strictEqual(st.conflicts, 0); assert.deepStrictEqual(await A.vers('n1'), []);

  // 3. both devices change the same note: later edit wins everywhere, earlier one is kept once in history
  await sleep(2); await A.note('n2', 'Second from A'); await sleep(2); await B.note('n2', 'Second from B (later)');
  await A.sync(remote); st = await B.sync(remote); assert.strictEqual(st.conflicts, 1);
  await A.sync(remote); await B.sync(remote); await A.sync(remote);
  for (const d of [A, B]) { assert.strictEqual(await d.read('n2'), 'Second from B (later)'); assert.deepStrictEqual(await d.vers('n2'), ['Second from A']); }

  // 4. permanent delete on one device removes the note and its file on the other, and from the folder
  await Sync.tomb(A.ctx, ['n1', 'b1']); await A.sync(remote);
  assert(!remote.files.has('blob/b1'), 'attachment file removed from the folder');
  st = await B.sync(remote); assert.strictEqual(st.removed, 2);
  assert.strictEqual(await B.read('n1'), 'tomb'); assert.strictEqual(await B.read('b1'), 'tomb');
  await A.sync(remote); assert.strictEqual(await A.read('n1'), 'tomb', 'deleted note does not come back');

  // 5. an edit made after a deletion elsewhere wins over the older deletion
  await A.note('n3', 'Third'); await A.sync(remote); await B.sync(remote);
  await Sync.tomb(A.ctx, ['n3']); await sleep(2); await B.note('n3', 'Third, edited after the delete');
  await A.sync(remote); await B.sync(remote); await A.sync(remote);
  assert.strictEqual(await A.read('n3'), 'Third, edited after the delete');

  // 6. the storage service cannot forge a deletion, roll a note back, or swap contents
  let idx = JSON.parse(remote.files.get('index'));
  const live = idx.items.find(o => o.id === 'n2');
  idx.items = idx.items.map(o => o.id === 'n2' ? { id: 'n2', type: 'tomb', ref: '', was: 'note', mt: live.mt + 99999, dv: 'evil', sig: live.sig } : o);
  remote.files.set('index', JSON.stringify(idx));
  st = await B.sync(remote); assert(st.rejected >= 1); assert.strictEqual(await B.read('n2'), 'Second from B (later)', 'forged deletion ignored');
  idx = JSON.parse(remote.files.get('index'));
  idx.items = idx.items.map(o => o.id === 'n2' ? { ...o, mt: o.mt + 5 } : o);       // same contents, bumped stamp
  remote.files.set('index', JSON.stringify(idx));
  st = await A.sync(remote); assert(st.rejected >= 1, 'bumped stamp rejected');
  await B.note('n2', 'Second, healthy again'); await B.sync(remote); await A.sync(remote);
  assert.strictEqual(await A.read('n2'), 'Second, healthy again');
  // a corrupted attachment is refused
  const b2 = { id: 'b2', type: 'blob', ref: 'n2', ...(await VN.sealItem(A.ctx.session, 'b2', 'blob', new Uint8Array(1000).fill(7))) };
  await Sync.put(A.ctx, b2); await A.sync(remote);
  const bad = remote.files.get('blob/b2').slice(); bad[10] ^= 1; remote.files.set('blob/b2', bad);
  st = await B.sync(remote); assert(st.rejected >= 1); assert.strictEqual(await B.store.get('b2'), undefined, 'corrupted file not stored');
  remote.files.set('blob/b2', b2.ct); st = await B.sync(remote); assert.strictEqual(st.pulled, 1);

  // 7. another device writing at the same moment causes a retry, not a lost update
  await A.note('n4', 'Fourth'); remote.failWrites(2); st = await A.sync(remote);
  await B.sync(remote); assert.strictEqual(await B.read('n4'), 'Fourth');
  remote.failWrites(9); await A.note('n5', 'Fifth'); await fails(A.sync(remote), 'endless collisions'); remote.failWrites(0);
  await A.sync(remote); await B.sync(remote); assert.strictEqual(await B.read('n5'), 'Fifth');

  // 8. a passphrase change on one device reaches the other; a forged vault header does not
  const NEWPASS = 'a completely new passphrase';
  A.vault.header = await VN.changePassphrase(A.vault, A.ctx.session, NEWPASS); await Sync.touchMeta(A.ctx);
  await A.sync(remote); st = await B.sync(remote); assert(st.metaChanged);
  await VN.openVault(B.vault, NEWPASS, made.vault.sk); await fails(VN.openVault(B.vault, PASS, made.vault.sk), 'old passphrase after synced change');
  idx = JSON.parse(remote.files.get('index')); idx.meta.name = 'Hijacked'; idx.meta.mt += 1000; remote.files.set('index', JSON.stringify(idx));
  st = await A.sync(remote); assert(st.rejected >= 1); assert.strictEqual(A.vault.name, 'Shared', 'forged vault details ignored');
  await Sync.touchMeta(A.ctx); await A.sync(remote);

  // 9. many small syncs do not leave an ever-growing pile of files
  for (let i = 0; i < 45; i++) { await A.note('n4', 'Fourth v' + i); await A.sync(remote); }
  const segCount = [...remote.files.keys()].filter(k => k.startsWith('seg/')).length;
  assert(segCount <= 32, 'segment files stay bounded, got ' + segCount);
  await B.sync(remote); assert.strictEqual(await B.read('n4'), 'Fourth v44');
  for (const d of [A, B]) assert.strictEqual(await d.read('n5'), 'Fifth');

  // 10. a third device joining late ends up identical to the others
  const C = await device('cccc', { ...made.vault, header: A.vault.header, meta: A.vault.meta }, NEWPASS);
  await C.sync(remote);
  const view = async d => JSON.stringify((await d.store.manifest(d.vault.id)).map(m => m.id + '@' + m.mt + m.dv + m.type).sort());
  await A.sync(remote); await B.sync(remote);
  assert.strictEqual(await view(C), await view(A)); assert.strictEqual(await view(B), await view(A));

  // 11. items from before sync existed get identical stamps on every device, so they do not clash
  const old = await VN.createVault('Old', PASS, { iter: 1000 });
  const mk = async () => { const store = memStore(); const session = await VN.openVault(old.vault, PASS, old.vault.sk); return { store, vault: structuredClone(old.vault), session, device: 'x' + Math.random(), saveVault: async () => {} }; };
  const sealed = { id: 'o1', vaultId: old.vault.id, type: 'note', ref: '', ...(await VN.sealJSON(old.session, 'o1', 'note', { id: 'o1', title: 'Old note', updated: 1700000000000 })) };
  const X = await mk(), Y = await mk();
  await X.store.put(structuredClone(sealed)); await Y.store.put(structuredClone(sealed));
  assert.strictEqual(await Sync.migrate(X), 1); await Sync.migrate(Y); assert.strictEqual(await Sync.migrate(X), 0, 'migration runs once');
  const mx = (await X.store.manifest(old.vault.id))[0], my = (await Y.store.manifest(old.vault.id))[0];
  assert.deepStrictEqual(mx, my); assert.strictEqual(mx.mt, 1700000000000);
  const r2 = memRemote(); X.vault.meta = Y.vault.meta;
  await Sync.runFiles(X, r2, 'dropbox'); st = await Sync.runFiles(Y, r2, 'dropbox'); assert.strictEqual(st.pulled + st.conflicts + st.pushed, 0);

  // 12. package import while locked: newer stamp wins, deletion markers survive the round trip
  const pkg = VN.readPackage(VN.makePackage([VN.packVault(A.vault, [...A.store.items_.values()])]))[0];
  const fresh = memStore(); assert.strictEqual(await Sync.importItems(fresh, A.vault.id, pkg.items), A.store.items_.size);
  assert.strictEqual(await Sync.importItems(fresh, A.vault.id, pkg.items), 0, 'importing the same package twice changes nothing');
  assert.strictEqual((await fresh.get('n1')).type, 'tomb');
  assert(await VN.verifyItem(A.ctx.session, await fresh.get('n4')), 'signatures survive export and import');

  // a recovery code made on one device works on the others, and turning it off carries too
  { const code = await VN.recMake(); A.vault.rec = await VN.recSet(A.ctx.session, code, Sync.tick(), 'aaaa'); await A.sync(remote); st = await B.sync(remote); assert.strictEqual(st.metaChanged, true); await VN.recOpen(B.vault, code);
    const w0 = remote.files.get('index'); await A.sync(remote); await B.sync(remote); assert.strictEqual(remote.files.get('index'), w0, 'no needless writes');
    // an older version writes the index without it: it is put back
    const ix = JSON.parse(w0); delete ix.meta.rec; remote.files.set('index', JSON.stringify(ix)); await B.sync(remote); assert(JSON.parse(remote.files.get('index')).meta.rec); await VN.recOpen(B.vault, code);
    const forged = JSON.parse(remote.files.get('index')); forged.meta.rec.mt += 1e6; remote.files.set('index', JSON.stringify(forged)); await A.sync(remote); await VN.recOpen(A.vault, code); assert.notStrictEqual(A.vault.rec.mt, forged.meta.rec.mt);
    A.vault.rec = await VN.recSet(A.ctx.session, null, Sync.tick(), 'aaaa'); await A.sync(remote); await B.sync(remote); assert.strictEqual(B.vault.rec.box, null); }

  // combining edits to different parts of one note
  { const mv = await VN.createVault('Parts', PASS, { iter: 1000 }), mr = memRemote();
    const dev = async name => { const store = memStore(), vault = structuredClone(mv.vault), session = await VN.openVault(vault, PASS, mv.vault.sk), c = { store, vault, session, device: name, saveVault: async () => {} }; await Sync.migrate(c);
      const o = { c, store, get: async id => VN.openJSON(session, await store.get(id)), sync: () => Sync.runFiles(c, mr, 'dropbox'),
        save: async (id, change, old) => { const r = await store.get(id), was = r ? await VN.openJSON(session, r) : null, n = was ? structuredClone(was) : { id, title: '', body: '', folder: '', tags: [], fields: [], atts: [], created: 1, trashedAt: null }; change(n); n.updated = Date.now(); if (!old) Sync.stampParts(n, was, Sync.tick()); await sleep(2); await Sync.put(c, { id, type: 'note', ref: '', ...(await VN.sealJSON(session, id, 'note', n)) }); await sleep(2); },
        vers: async id => { const out = []; for (const r of await store.byRef(id)) if (r.type === 'ver') out.push({ id: r.id, ...(await VN.openJSON(session, r)) }); return out; } }; return o; };
    const P = await dev('pppp'), Q = await dev('qqqq'); Q.c.vault.meta = P.c.vault.meta;
    const settle = async () => { for (let i = 0; i < 3; i++) { await P.sync(); await Q.sync(); } };
    const agree = async id => { const a = await P.get(id), b = await Q.get(id); assert.deepStrictEqual({ ...a, pt: 0 }, { ...b, pt: 0 }); const w = mr.files.get('index'); await settle(); assert.strictEqual(mr.files.get('index'), w, 'quiet once agreed'); return a; };
    await P.save('m', n => { n.title = 'Bank'; n.body = 'text'; n.tags = ['a', 'b']; n.atts = [{ id: 'f1', name: 'one' }]; n.fields = [{ label: 'user', value: 'u1' }, { label: 'pass', value: 'p1' }]; }); await settle();
    // different parts: everything from both, no clash, whichever is later
    await P.save('m', n => { n.body = 'text from P'; n.tags = ['b', 'c']; n.atts.push({ id: 'f2', name: 'two' }); }); await Q.save('m', n => { n.title = 'Bank (Q)'; n.tags = ['a', 'b', 'd']; n.atts = []; }); await settle();
    let n = await agree('m'); assert.strictEqual(n.body, 'text from P'); assert.strictEqual(n.title, 'Bank (Q)'); assert.deepStrictEqual([...n.tags].sort(), ['b', 'c', 'd']); assert.deepStrictEqual(n.atts.map(x => x.id), ['f2'], 'a removal is not undone'); assert(!n.clash); assert.strictEqual((await P.vers('m')).length, 0);
    // user name on one, password on the other: never mixed
    await P.save('m', n => { n.fields[0].value = 'u-from-P'; }); await Q.save('m', n => { n.fields[1].value = 'p-from-Q'; n.folder = 'Money'; }); await settle(); n = await agree('m');
    assert.deepStrictEqual(n.fields.map(f => f.value), ['u1', 'p-from-Q']); assert.strictEqual(n.folder, 'Money'); assert.deepStrictEqual(n.clash.parts, ['fields']); let vs = await P.vers('m'); assert.strictEqual(vs.length, 1); assert.strictEqual(vs[0].id, n.clash.ver); assert.deepStrictEqual(vs[0].note.fields.map(f => f.value), ['u-from-P', 'p1']); assert.deepStrictEqual((await Q.vers('m')).map(v => v.id), [n.clash.ver]);
    // choosing on one device settles it on both, alongside an unrelated edit on the other
    await P.save('m', n => { n.clash = { ...n.clash, done: Date.now() }; }); await Q.save('m', n => { n.body = 'more from Q'; }); await settle(); n = await agree('m'); assert(n.clash.done); assert.strictEqual(n.body, 'more from Q');
    // to Trash on one, edited on the other: the edit wins; to Trash alone stays there
    await P.save('m', n => { n.trashedAt = Date.now(); }); await Q.save('m', n => { n.body = 'still needed'; }); await settle(); n = await agree('m'); assert.strictEqual(n.trashedAt, null); assert.strictEqual(n.body, 'still needed');
    await P.save('m', n => { n.trashedAt = Date.now(); }); await settle(); assert((await agree('m')).trashedAt); await P.save('m', n => { n.trashedAt = null; }); await settle();
    // the same change made on both is no clash
    await P.save('m', n => { n.title = 'Same'; }); await Q.save('m', n => { n.title = 'Same'; n.body = 'x'; }); await settle(); n = await agree('m'); assert.strictEqual(n.title, 'Same'); assert.strictEqual(n.body, 'x');
    // an older version of the app saves without records: nothing is guessed, and nothing is lost
    const lost = async () => { const cur = await agree('m'), all = [cur, ...(await P.vers('m')).map(v => v.note)]; return s => all.some(x => JSON.stringify(x).includes(s)); };
    await P.save('m', n => { n.body = 'old app text'; }, true); await Q.save('m', n => { n.body = 'new app text'; }); await settle(); let kept = await lost(); assert(kept('old app text') && kept('new app text'));
    await P.save('m', n => { n.body = 'old app again'; }, true); await P.save('m', n => { n.title = 'then the new app'; }); await Q.save('m', n => { n.body = 'Q wrote too'; }); await settle(); kept = await lost(); assert(kept('old app again') && kept('Q wrote too') && kept('then the new app'));
    // notes from before this version, first edited with it
    await P.save('o', n => { n.title = 'Old'; n.body = 'b'; }, true); await settle(); await P.save('o', n => { n.title = 'Old, retitled'; }); await Q.save('o', n => { n.body = 'b, longer'; }); await settle(); n = await agree('o'); assert.strictEqual(n.title, 'Old, retitled'); assert.strictEqual(n.body, 'b, longer');
    // many random edits: both devices always end the same, and every text ever written on the last round is somewhere
    let seed = 7; const rnd = k => (seed = (seed * 1103515245 + 12345) % 2147483648) % k;
    for (let round = 0; round < 25; round++) { const wrote = [], start = await P.get('o'); for (const d of [P, Q]) for (let i = rnd(3); i > 0; i--) { const t = 'r' + round + d.c.device + i; wrote.push([d, t]); await d.save('o', n => { const w = rnd(5); if (w === 0) n.title = t; else if (w === 1) n.body = t; else if (w === 2) n.tags = [...n.tags.slice(rnd(2)), t]; else if (w === 3) n.fields = [{ label: 'x', value: t }]; else n.folder = t; }); }
      const last = {}; for (const [d] of wrote) last[d.c.device] = await d.get('o'); await settle(); const cur = await agree('o'), all = JSON.stringify([cur, ...(await P.vers('o')).map(v => v.note)]); for (const o of Object.values(last)) for (const k of ['title', 'body', 'folder']) assert(!o[k] || o[k] === start[k] || all.includes(JSON.stringify(o[k])), 'round ' + round + ' lost ' + k + ' ' + o[k]); } }

  // 13. a device whose clock is a year fast
  const real = Date.now, YEAR = 365 * 864e5, load = () => { delete require.cache[require.resolve('./sync.js')]; return require('./sync.js'); };
  const v13 = await VN.createVault('Clocks', PASS, { iter: 1000 });
  const dev = async (name, ahead) => {
    const S = load(), store = memStore(), session = await VN.openVault(v13.vault, PASS, v13.vault.sk), c = { store, vault: structuredClone(v13.vault), session, device: name, saveVault: async () => {} };
    const on = async fn => { Date.now = () => real() + ahead; try { return await fn(); } finally { Date.now = real; } };
    const o = { S, c, store, tell: () => on(async () => S.time(real())), sync: r => on(() => S.runFiles(c, r, 'dropbox')), skew: () => on(async () => S.skew()),
      note: (id, title) => on(async () => S.put(c, { id, type: 'note', ref: '', ...(await VN.sealJSON(session, id, 'note', { id, title, atts: [] })) })), del: id => on(() => S.tomb(c, [id])),
      read: async id => { const r = await store.get(id); return r && r.type === 'note' ? (await VN.openJSON(session, r)).title : r ? r.type : undefined; }, future: async () => (await store.manifest(c.vault.id)).filter(m => m.mt > real() + 6e5).length,
      vers: async id => { const out = []; for (const r of await store.byRef(id)) out.push((await VN.openJSON(session, r)).note.title); return out; } };
    await on(() => S.migrate(c)); return o;
  };
  const F = await dev('ffff', YEAR), G = await dev('gggg', 0), r13 = memRemote();
  G.c.vault.meta = F.c.vault.meta;
  await F.note('a', 'from the fast one'); await F.sync(r13); assert.strictEqual(await F.future(), 1, 'nothing outside has said the time yet');
  await G.tell(); assert.strictEqual(await G.skew(), 0); st = await G.sync(r13);
  assert.strictEqual(st.fixed, 1); assert.strictEqual(await G.read('a'), 'from the fast one', 'its new note still arrives'); assert.strictEqual(await G.future(), 0, 'and the wrong time does not');
  await sleep(2); await G.note('a', 'edited later on the good one'); assert.strictEqual(await G.future(), 0, 'a wrong clock does not spread'); await G.sync(r13);
  await F.tell(); assert.strictEqual(await F.skew(), 365 * 1440); await F.sync(r13); await G.sync(r13); await F.sync(r13);
  assert.strictEqual(await F.future(), 0);
  // both changed as far as the fast device can tell (it had to restamp its copy); nothing is lost either way
  for (const d of [F, G]) { const all = [await d.read('a'), ...await d.vers('a')]; assert(all.includes('edited later on the good one'), JSON.stringify(all)); }
  await sleep(2); await G.note('a', 'good one again'); await G.sync(r13); await F.sync(r13); assert.strictEqual(await F.read('a'), 'good one again', 'once the time is known, the later edit wins');
  await F.note('b', 'made with a corrected stamp'); assert.strictEqual(await F.future(), 0); await F.sync(r13); st = await G.sync(r13); assert.strictEqual(await G.read('b'), 'made with a corrected stamp'); assert.strictEqual(st.fixed, 0);
  const sigs = async d => JSON.stringify((await d.store.manifest(d.c.vault.id)).map(m => m.id + '@' + m.mt + m.dv).sort()); await G.sync(r13); await F.sync(r13); assert.strictEqual(await sigs(F), await sigs(G), 'both settle on the same state');
  const w = r13.puts; await F.sync(r13); await G.sync(r13); assert.strictEqual(r13.puts, w, 'and then stay quiet');
  // a deletion from a device that still has the wrong time does not beat an edit it never saw
  const H = await dev('hhhh', YEAR); H.c.vault.meta = G.c.vault.meta; await H.sync(r13); await H.del('b'); await sleep(2); await G.note('b', 'edited meanwhile'); await H.sync(r13); await G.sync(r13); assert.strictEqual(await G.read('b'), 'edited meanwhile');
  // a slow device: its edits count at the true time
  const L = await dev('llll', -YEAR); L.c.vault.meta = G.c.vault.meta; await L.tell(); assert.strictEqual(await L.skew(), -365 * 1440); await L.sync(r13); await sleep(2); await L.note('b', 'from the slow one'); await L.sync(r13); await G.sync(r13); assert.strictEqual(await G.read('b'), 'from the slow one');

  console.log('ALL SYNC TESTS PASSED');
})().catch(e => { console.error('FAIL', e); process.exit(1); });
