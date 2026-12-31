// Vault Notes sync engine. Tracks changes, carries deletions, and merges two copies of a vault.
// It never sees plaintext except to keep a history copy when two devices changed the same note.
//
// ctx   = { store, vault, session, device, saveVault() }
// store = the app's Store interface (get, put, putMany, manifest, ids, items)
const Sync = (() => {
  // ---- the time ----
  // Edits are ordered by time, so a device with a wrong clock could win or lose clashes it should not. When something outside the
  // device (the relay, Dropbox, or another device that has asked one of those) says what the time is, stamps use that instead of
  // the device's own clock. The knowledge lapses after ten minutes by the device's clock, which also covers the clock being changed.
  let clock = 0, off = 0, offAt = 0;
  const AHEAD = 5 * 60e3, LAPSE = 10 * 60e3;
  const known = () => offAt > 0 && Math.abs(Date.now() - offAt) < LAPSE;
  const now = () => Date.now() + (known() ? off : 0);
  const time = ms => { if (!(ms > 1.6e12)) return; const d = ms - Date.now(); off = Math.abs(d) < 60e3 ? 0 : d; offAt = Date.now(); };
  const skew = () => (known() && Math.abs(off) >= AHEAD ? Math.round(-off / 60e3) : 0);        // minutes this device is fast (or slow, if negative)
  const tick = () => (clock = Math.max(now(), clock + 1));
  const sameBytes = (a, b) => !!a && !!b && a.length === b.length && a.every((x, i) => x === b[i]);
  // the same item under another stamp, as when two devices each corrected the time on it
  const sameItem = (a, b) => !!a && !!b && a.type === b.type && (a.type === 'tomb' || (sameBytes(a.iv, b.iv) && sameBytes(a.ct, b.ct)));
  const seen = mt => { if (mt > clock) clock = mt; };
  const keyOf = r => r.mt + ':' + r.dv;
  const newer = (a, b) => a.mt !== b.mt ? a.mt > b.mt : String(a.dv) > String(b.dv);
  // ---- combining two versions of one note ----
  // A note is made of parts. Every save records, inside the encrypted note, when each part last changed (`pt`), so when two devices
  // changed the same note, changes to different parts can both be kept. Things that belong together are one part, so one device's
  // user name can never end up with the other's password.
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const ONE = ['title', 'body', 'folder', 'fields', 'trashedAt'], SETS = { tags: x => String(x), atts: x => String(x.id) }, SKIP = ['id', 'pt', 'created', 'updated', 'clash'];
  const partsOf = (...ns) => [...new Set([...ONE, ...ns.flatMap(n => Object.keys(n))])].filter(k => !SETS[k] && !SKIP.includes(k));
  const none = v => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);
  const same = (a, b) => (none(a) && none(b)) || eq(a, b);
  // A mark of the whole note, so that a save by an older version of the app, which carries the records along without updating them, is noticed.
  const mark = n => { const t = JSON.stringify(Object.keys(n).filter(k => !['pt', 'updated', 'clash'].includes(k)).sort().map(k => [k, n[k]])); let a = 0xdeadbeef, b = 0x41c6ce57;
    for (let i = 0; i < t.length; i++) { const c = t.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); } return (a >>> 0).toString(36) + (b >>> 0).toString(36); };
  const sound = n => !!(n && n.pt && n.pt._ === mark(n));
  // called on every save: `was` is the note as it was before (or null for a new one)
  function stampParts(note, was, t) {
    const old = !was ? {} : sound(was) ? was.pt : { ...(was.pt || {}), ...Object.fromEntries(partsOf(was).map(k => [k, was.updated || 0])) }, pt = { ...old };      // without records, every part is as old as the note's last save
    for (const k of partsOf(note, was || {})) if (!was || !same(note[k], was[k])) pt[k] = t;
    for (const k of Object.keys(SETS)) {
      const id = SETS[k], a = new Set(((was && was[k]) || []).map(id)), b = new Set((note[k] || []).map(id)), gone = { ...((pt['-' + k]) || {}) }, came = { ...((pt['+' + k]) || {}) };
      for (const x of b) if (!a.has(x)) { came[x] = t; delete gone[x]; }
      for (const x of a) if (!b.has(x)) { gone[x] = t; delete came[x]; }
      const cap = o => Object.fromEntries(Object.entries(o).sort((x, y) => y[1] - x[1]).slice(0, 200));
      pt['-' + k] = cap(gone); pt['+' + k] = cap(came);
    }
    note.pt = pt; pt._ = mark(note); return note;
  }
  // Two versions of one note, `a` being the later. `since` is when both devices last agreed on it (0 if not known).
  // Resolves to { note, both: [parts changed on both] }. For a part changed on both the later version's is used and the caller keeps the other.
  // Returns null when it cannot tell what changed, as with a note last saved by a version of the app that did not record parts.
  function combine(a, b, since) {
    if (!sound(a) || !sound(b) || !since) return null;
    const out = { ...a, pt: { ...a.pt } }, both = [];
    for (const k of partsOf(a, b)) {
      const ta = a.pt[k] || 0, tb = b.pt[k] || 0;
      if (same(a[k], b[k])) { out.pt[k] = Math.max(ta, tb); continue; }
      if (k === 'trashedAt' && a[k] && b[k]) continue;
      const ca = ta > since, cb = tb > since;
      if (cb && !ca) { if (b[k] === undefined) delete out[k]; else out[k] = b[k]; out.pt[k] = tb; }
      else if (ca && cb) both.push(k);
      else if (!ca && !cb) return null;           // they differ, yet neither says it changed: the records do not add up
    }
    for (const k of Object.keys(SETS)) {
      const id = SETS[k], all = new Map(); for (const x of [...(a[k] || []), ...(b[k] || [])]) if (!all.has(id(x))) all.set(id(x), x);
      const m = (n, s) => (n.pt && n.pt[s + k]) || {}, inA = new Set((a[k] || []).map(id)), inB = new Set((b[k] || []).map(id));
      out[k] = [...all].filter(([i]) => {
        if (inA.has(i) && inB.has(i)) return true;
        const without = inA.has(i) ? b : a, holder = inA.has(i) ? a : b;
        const goneAt = m(without, '-')[i] || 0, cameAt = m(holder, '+')[i] || 0;
        return !(goneAt > since && goneAt >= cameAt);        // taken off on one side since they agreed, and not put back later on the other
      }).map(e => e[1]);
      for (const s of ['+', '-']) { const j = { ...m(a, s) }; for (const [i, t] of Object.entries(m(b, s))) j[i] = Math.max(j[i] || 0, t); out.pt[s + k] = j; }
    }
    if (out.trashedAt && both.length === 0 && !(a.trashedAt && b.trashedAt)) {      // moved to Trash on one side, edited on the other: the edit shows it is still wanted
      const edited = a.trashedAt ? b : a; if (partsOf(edited).some(k => k !== 'trashedAt' && (edited.pt[k] || 0) > since)) out.trashedAt = null;
    }
    out.created = Math.min(a.created || Infinity, b.created || Infinity); if (!isFinite(out.created)) delete out.created;
    out.updated = Math.max(a.updated || 0, b.updated || 0);
    if (a.clash || b.clash) { const c = [a.clash, b.clash].filter(Boolean).sort((x, y) => (y.at || 0) - (x.at || 0) || (y.done || 0) - (x.done || 0)); out.clash = c[0]; }
    out.pt._ = mark(out);
    return { note: out, both };
  }
  // so that edits made after opening the app sort after everything already here, even if another device's clock is a little ahead
  async function wake(ctx) { for (const m of await ctx.store.manifest(ctx.vault.id)) if (m.mt < now() + AHEAD) seen(m.mt); }
  const SEG_LIMIT = 30, SEG_BYTES = 4 * 1024 * 1024;

  // ---- local writes: every stored item gets a signed change stamp ----
  async function put(ctx, rec) {
    rec.vaultId = ctx.vault.id; rec.mt = tick(); rec.dv = ctx.device;
    rec.sig = await VN.signItem(ctx.session, rec);
    await ctx.store.put(rec);
    return rec;
  }
  // a deletion leaves a small signed marker, so other copies delete the item too instead of sending it back
  async function tomb(ctx, ids) {
    const out = [];
    for (const id of ids) {
      const old = await ctx.store.get(id);
      if (!old || old.type === 'tomb') continue;
      const t = { id, vaultId: ctx.vault.id, type: 'tomb', was: old.type, ref: '', mt: tick(), dv: ctx.device };
      t.sig = await VN.signItem(ctx.session, t);
      out.push(t);
    }
    if (out.length) await ctx.store.putMany(out);
    return out.length;
  }
  async function touchMeta(ctx) {
    ctx.vault.meta = await VN.signMeta(ctx.session, ctx.vault, tick(), ctx.device);
    await ctx.saveVault();
  }
  // Once the time is known, anything held here that is stamped in the future gets a true stamp. Contents are untouched.
  async function settle(ctx) {
    if (!known()) return 0;
    const lim = now() + AHEAD; let n = 0; if (clock > lim) clock = 0;
    for (const m of await ctx.store.manifest(ctx.vault.id)) {
      if (!(m.mt > lim)) continue;
      const r = await ctx.store.get(m.id); if (r) { await put(ctx, r); n++; }
    }
    if (ctx.vault.rec && ctx.vault.rec.mt > lim) { ctx.vault.rec = await VN.recSign(ctx.session, ctx.vault.rec, tick(), ctx.device); await ctx.saveVault(); n++; }
    if (ctx.vault.meta && ctx.vault.meta.mt > lim) { await touchMeta(ctx); n++; }
    return n;
  }
  // Items written before sync existed get a stamp derived from their own contents, so every device
  // that holds the same old item gives it the same stamp. Adds fields only; never rewrites contents.
  async function migrate(ctx) {
    const v = ctx.vault;
    if (v.fmt === 2 && v.meta) return 0;
    let n = 0;
    for (const type of ['note', 'ver', 'blob']) {
      for (const id of await ctx.store.ids(v.id, type)) {
        const r = await ctx.store.get(id);
        if (!r || r.mt !== undefined) continue;
        let mt = 1;
        try {
          if (type === 'note') mt = (await VN.openJSON(ctx.session, r)).updated || 1;
          else if (type === 'ver') mt = (await VN.openJSON(ctx.session, r)).at || 1;
        } catch (e) { continue; }                  // unreadable items are left exactly as they are
        r.mt = mt; r.dv = '0'; r.sig = await VN.signItem(ctx.session, r);
        await ctx.store.put(r); n++;
      }
    }
    if (!v.meta) v.meta = await VN.signMeta(ctx.session, v, v.created || 1, '0');
    v.fmt = 2; await ctx.saveVault();
    return n;
  }

  // ---- merging another copy into this one ----
  // entries: the other copy's items (stamps, and contents where already in hand).
  // fetchFull(entry) returns the complete item for an entry whose contents are held elsewhere.
  async function mergeRemote(ctx, rmeta, entries, baseKey, fetchFull) {
    const { store, vault, session } = ctx; await settle(ctx);
    const lim = known() ? now() + AHEAD : Infinity;
    const base = (vault.sync && vault.sync.base && vault.sync.base[baseKey]) || null;
    const stats = { pulled: 0, removed: 0, conflicts: 0, rejected: 0, pushed: 0, metaChanged: false, changedIds: [], fixed: 0, combined: 0 };
    const lm = new Map((await store.manifest(vault.id)).map(m => [m.id, m]));
    const keepConflict = async rec => {
      if (!rec || rec.type !== 'note') return;
      let obj; try { obj = await VN.openJSON(session, rec); } catch (e) { return; }
      const id = await VN.conflictId(rec.id, rec.mt, rec.dv);
      if (lm.has(id) || await store.get(id)) return;
      const ver = await put(ctx, { id, type: 'ver', ref: rec.id, ...(await VN.sealJSON(session, id, 'ver', { at: Math.min(rec.mt, now()), note: obj, conflict: true })) });
      lm.set(id, ver); stats.conflicts++;
    };
    // Both sides changed this note. Keep both sets of changes where they are to different parts; where they are to the same part, the
    // later one is shown, the other is kept in History, and the note is marked so the person can choose.
    const merge = async (l, held, full, remoteLater) => {
      let mine, theirs; try { mine = await VN.openJSON(session, held); theirs = await VN.openJSON(session, full); } catch (e) { return false; }
      const [a, b, bRec] = remoteLater ? [theirs, mine, held] : [mine, theirs, full];
      if (a.kind === 'keys') return false;
      const was = base && base[l.id] ? +String(base[l.id]).split(':')[0] : 0, r = combine(a, b, was); if (!r) return false;
      if (r.both.length) { await keepConflict(bRec); r.note.clash = { ver: await VN.conflictId(bRec.id, bRec.mt, bRec.dv), parts: r.both, at: Math.min(bRec.mt, now()) }; }
      // Two devices combining the same pair get the same contents under different stamps; the next sync sees they are equal and settles on one.
      if (!r.both.length && eq({ ...r.note, pt: 0, updated: 0 }, { ...a, pt: 0, updated: 0 })) return remoteLater ? 'take' : 'keep';
      const rec = { id: l.id, type: 'note', ref: '', ...(await VN.sealJSON(session, l.id, 'note', r.note)) };
      await put(ctx, rec); lm.set(l.id, rec); stats.combined++; if (!r.both.length) stats.pulled++; stats.changedIds.push(l.id); if (r.both.length) stats.clashed = (stats.clashed || 0) + 1;
      return 'done';
    };
    for (const r of entries) {
      if (!(r.mt > 0) || !r.dv) { stats.rejected++; continue; }
      const l = lm.get(r.id);
      if (l && l.mt === r.mt && String(l.dv) === String(r.dv)) continue;
      const localChanged = !!l && (!base || base[r.id] !== keyOf(l)), remoteChanged = !base || base[r.id] !== keyOf(r);
      // stamped in the future by a device with a fast clock: its time says nothing, so it only wins where nothing changed here
      const late = r.mt > lim, remoteWins = !l || (late ? !localChanged : newer(r, l));
      const clash = !!l && l.type === 'note' && r.type === 'note' && localChanged && remoteChanged;
      if (!remoteWins && !clash) continue;
      const full = r.sig && (r.type === 'tomb' || r.ct) ? r : await fetchFull(r);      // entries may be bare stamps
      if (!full || full.mt !== r.mt || String(full.dv) !== String(r.dv) || !(await VN.verifyItem(session, full))) { stats.rejected++; continue; }
      if (!late) seen(r.mt);
      const held = l ? await store.get(r.id) : null, same = sameItem(held, full);
      if (same && (late || !remoteWins)) continue;
      if (clash && !same) {
        const how = await merge(l, held, full, remoteWins);
        if (how === 'done' || how === 'keep') continue;
        if (how !== 'take') await keepConflict(remoteWins ? held : full);
      }
      if (!remoteWins) continue;
      const { n, seg, ...clean } = full;
      if (late) { await put(ctx, clean); stats.fixed++; } else await store.put(clean);
      lm.set(r.id, clean);
      stats.pulled++; stats.changedIds.push(r.id); if (r.type === 'tomb') stats.removed++;
    }
    if (rmeta && rmeta.meta && rmeta.meta.sig && (!vault.meta || newer(rmeta.meta, vault.meta))) {
      const cand = { ...vault, name: rmeta.name, hint: rmeta.hint, header: rmeta.header, meta: rmeta.meta };
      if (await VN.verifyMeta(session, cand)) {
        vault.name = cand.name; vault.hint = cand.hint; vault.header = cand.header; vault.meta = cand.meta;
        if (cand.meta.mt > lim) await touchMeta(ctx); else seen(cand.meta.mt);
        stats.metaChanged = true; await ctx.saveVault();
      } else stats.rejected++;
    }
    // the recovery code's lock has its own stamp, so older versions of the app that do not know it cannot disturb it
    if (rmeta && rmeta.rec && (!vault.rec || newer(rmeta.rec, vault.rec)) && await VN.recVerify(session, rmeta.rec)) { vault.rec = rmeta.rec; stats.metaChanged = true; await ctx.saveVault(); }
    return stats;
  }
  async function recordBase(ctx, baseKey) {
    const v = ctx.vault;
    v.sync = v.sync || {}; v.sync.base = v.sync.base || {};
    v.sync.base[baseKey] = Object.fromEntries((await ctx.store.manifest(v.id)).map(m => [m.id, keyOf(m)]));
    await ctx.saveVault();
  }

  // ---- syncing with a folder of files (Dropbox and similar) ----
  // remote = { readIndex() -> {index, rev}, writeIndex(index, rev) -> bool, getFile(name), putFile(name, bytes), delFile(name) }
  // Layout: index.json lists every item's stamp. Notes and versions travel in batched "segment" files,
  // attachments as one file each, so a small change uploads a small file.
  async function runFiles(ctx, remote, baseKey) {
    const { store, vault } = ctx, te = new TextEncoder(), td = new TextDecoder();
    await settle(ctx);
    for (let attempt = 0; attempt < 4; attempt++) {
      const { index, rev } = await remote.readIndex();
      if (index && (index.format !== 'vaultnotes-sync' || index.vaultId !== vault.id)) throw new Error('The sync folder holds something other than this vault.');
      if (index && index.v !== 1) throw new Error('The sync folder was written by a newer version of the app.');
      const ritems = index ? index.items : [];
      const segs = new Map();
      const fetchFull = async e => {
        if (e.type === 'blob') { const ct = await remote.getFile('blob/' + e.id); return ct ? { ...e, ct } : null; }
        if (!segs.has(e.seg)) {
          const b = await remote.getFile('seg/' + e.seg);
          segs.set(e.seg, b ? new Map(JSON.parse(td.decode(b)).items.map(o => [o.id, o])) : new Map());
        }
        const o = segs.get(e.seg).get(e.id);
        return o ? VN.itemIn(o, vault.id) : null;
      };
      const entries = ritems.map(o => (o.type === 'note' || o.type === 'ver')
        ? { id: String(o.id), vaultId: vault.id, type: o.type, ref: o.ref || '', mt: o.mt, dv: String(o.dv), sig: VN.unb64(o.sig || ''), seg: o.seg }
        : VN.itemIn(o, vault.id));
      const stats = await mergeRemote(ctx, index && index.meta ? VN.metaIn(vault.id, index.meta) : null, entries, baseKey, fetchFull);

      const rmap = new Map(ritems.map(o => [o.id, o]));
      const manifest = await store.manifest(vault.id);
      let out = [], fresh = [], pushed = 0;
      for (const m of manifest) {
        const ro = rmap.get(m.id); rmap.delete(m.id);
        if (ro && ro.mt === m.mt && String(ro.dv) === String(m.dv)) { out.push(ro); continue; }
        const rec = await store.get(m.id); if (!rec) continue;
        pushed++;
        if (rec.type === 'tomb') { out.push(VN.itemOut(rec)); if (rec.was === 'blob' && ro) Promise.resolve(remote.delFile('blob/' + rec.id)).catch(() => {}); }
        else if (rec.type === 'blob') { await remote.putFile('blob/' + rec.id, rec.ct); out.push(VN.itemOut(rec, true)); }
        else fresh.push(rec);
      }
      for (const ro of rmap.values()) out.push(ro);       // entries this device could not verify stay as they were
      // tidy up when too many segment files have built up: rewrite everything held here into fresh ones
      const have = new Set(manifest.map(m => m.id));
      if (new Set(out.map(o => o.seg).filter(Boolean)).size > SEG_LIMIT) {
        const keep = [];
        for (const o of out) {
          if (o.seg && have.has(o.id)) { const rec = await store.get(o.id); if (rec && rec.ct) { fresh.push(rec); continue; } }
          keep.push(o);
        }
        out = keep; pushed++;
      }
      let batch = [], size = 0;
      const flush = async () => {
        if (!batch.length) return;
        const name = Date.now().toString(36) + '-' + VN.uuid().slice(0, 8) + '.json';
        await remote.putFile('seg/' + name, te.encode(JSON.stringify({ items: batch.map(r => VN.itemOut(r)) })));
        for (const r of batch) out.push({ id: r.id, type: r.type, ref: r.ref || '', mt: r.mt, dv: r.dv, sig: VN.b64(r.sig), seg: name });
        batch = []; size = 0;
      };
      for (const r of fresh) { batch.push(r); size += r.ct.length; if (size > SEG_BYTES) await flush(); }
      await flush();

      const metaSame = !!(index && index.meta && vault.meta) && index.meta.mt === vault.meta.mt && String(index.meta.dv) === String(vault.meta.dv)
        && (!vault.rec || (!!index.meta.rec && index.meta.rec.mt === vault.rec.mt && String(index.meta.rec.dv) === String(vault.rec.dv)));
      if (index && !pushed && metaSame) { await recordBase(ctx, baseKey); return stats; }
      const next = { format: 'vaultnotes-sync', v: 1, vaultId: vault.id, meta: VN.metaOut(vault), items: out };
      if (!(await remote.writeIndex(next, rev))) continue;            // another device wrote first: merge again
      const live = new Set(out.map(o => o.seg).filter(Boolean)), gone = new Set();
      for (const o of ritems) if (o.seg && !live.has(o.seg) && !gone.has(o.seg)) { gone.add(o.seg); Promise.resolve(remote.delFile('seg/' + o.seg)).catch(() => {}); }
      await recordBase(ctx, baseKey);
      stats.pushed = pushed;
      return stats;
    }
    throw new Error('Sync kept colliding with another device. It will try again shortly.');
  }

  // ---- importing a package while locked: the newer stamp wins, older packages without stamps overwrite ----
  async function importItems(store, vaultId, items) {
    const lm = new Map((await store.manifest(vaultId)).map(m => [m.id, m]));
    const take = [];
    for (const r of items) {
      const l = lm.get(r.id);
      if (r.mt === undefined) { if (!l) take.push(r); continue; }       // never let an unstamped copy replace a stamped one
      if (!l || newer(r, l)) take.push(r);
    }
    if (take.length) await store.putMany(take);
    return take.length;
  }

  return { put, tomb, touchMeta, migrate, mergeRemote, recordBase, runFiles, importItems, keyOf, newer, tick, time, now, known, skew, settle, stampParts, combine, wake, partsOf, same };
})();
if (typeof module !== 'undefined') module.exports = Sync;
