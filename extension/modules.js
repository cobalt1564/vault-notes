// Vault Notes sync engine. Tracks changes, carries deletions, and merges two copies of a vault.
// It never sees plaintext except to keep a history copy when two devices changed the same note.
//
// ctx   = { store, vault, session, device, saveVault() }
// store = the app's Store interface (get, put, putMany, manifest, ids, items)
const Sync = (() => {
  let clock = 0;
  const tick = () => (clock = Math.max(Date.now(), clock + 1));
  const seen = mt => { if (mt > clock) clock = mt; };
  const keyOf = r => r.mt + ':' + r.dv;
  const newer = (a, b) => a.mt !== b.mt ? a.mt > b.mt : String(a.dv) > String(b.dv);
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
    const { store, vault, session } = ctx;
    const base = (vault.sync && vault.sync.base && vault.sync.base[baseKey]) || null;
    const stats = { pulled: 0, removed: 0, conflicts: 0, rejected: 0, pushed: 0, metaChanged: false, changedIds: [] };
    const lm = new Map((await store.manifest(vault.id)).map(m => [m.id, m]));
    const keepConflict = async rec => {
      if (!rec || rec.type !== 'note') return;
      let obj; try { obj = await VN.openJSON(session, rec); } catch (e) { return; }
      const id = await VN.conflictId(rec.id, rec.mt, rec.dv);
      if (lm.has(id) || await store.get(id)) return;
      const ver = await put(ctx, { id, type: 'ver', ref: rec.id, ...(await VN.sealJSON(session, id, 'ver', { at: rec.mt, note: obj, conflict: true })) });
      lm.set(id, ver); stats.conflicts++;
    };
    for (const r of entries) {
      if (!(r.mt > 0) || !r.dv) { stats.rejected++; continue; }
      const l = lm.get(r.id);
      if (l && l.mt === r.mt && String(l.dv) === String(r.dv)) continue;
      const localChanged = !!l && (!base || base[r.id] !== keyOf(l)), remoteChanged = !base || base[r.id] !== keyOf(r);
      const remoteWins = !l || newer(r, l);
      const clash = !!l && l.type === 'note' && r.type === 'note' && localChanged && remoteChanged;
      if (!remoteWins && !clash) continue;
      const full = r.sig && (r.type === 'tomb' || r.ct) ? r : await fetchFull(r);      // entries may be bare stamps
      if (!full || full.mt !== r.mt || String(full.dv) !== String(r.dv) || !(await VN.verifyItem(session, full))) { stats.rejected++; continue; }
      seen(r.mt);
      if (!remoteWins) { await keepConflict(full); continue; }
      if (clash) await keepConflict(await store.get(r.id));
      const { n, seg, ...clean } = full;
      await store.put(clean); lm.set(r.id, clean);
      stats.pulled++; stats.changedIds.push(r.id); if (r.type === 'tomb') stats.removed++;
    }
    if (rmeta && rmeta.meta && rmeta.meta.sig && (!vault.meta || newer(rmeta.meta, vault.meta))) {
      const cand = { ...vault, name: rmeta.name, hint: rmeta.hint, header: rmeta.header, meta: rmeta.meta };
      if (await VN.verifyMeta(session, cand)) {
        vault.name = cand.name; vault.hint = cand.hint; vault.header = cand.header; vault.meta = cand.meta;
        seen(cand.meta.mt); stats.metaChanged = true; await ctx.saveVault();
      } else stats.rejected++;
    }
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

      const metaSame = !!(index && index.meta && vault.meta) && index.meta.mt === vault.meta.mt && String(index.meta.dv) === String(vault.meta.dv);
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

  return { put, tomb, touchMeta, migrate, mergeRemote, recordBase, runFiles, importItems, keyOf, newer, tick };
})();

// Dropbox as a sync folder. Uses Dropbox's sign-in for apps with no server (PKCE, no app secret),
// and the "copy this code" variant, so there is no redirect back to the app.
// Only the vault's own app folder is touched, and only ciphertext is sent.
const Dropbox = (() => {
  const AUTH = 'https://www.dropbox.com/oauth2/authorize', TOKEN = 'https://api.dropboxapi.com/oauth2/token';
  const API = 'https://api.dropboxapi.com/2/', CONTENT = 'https://content.dropboxapi.com/2/';
  const te = new TextEncoder(), td = new TextDecoder();
  const b64url = u8 => VN.b64(u8).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const offline = () => new Error('Dropbox could not be reached. Check the connection.');

  async function begin(appKey) {
    const verifier = b64url(VN.rand(48));
    const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', te.encode(verifier))));
    const url = AUTH + '?' + new URLSearchParams({ client_id: appKey, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', token_access_type: 'offline' });
    return { verifier, url };
  }
  async function form(body) {
    let res;
    try { res = await fetch(TOKEN, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() }); }
    catch (e) { throw offline(); }
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error('Dropbox did not accept that (' + (j.error_description || j.error || res.status) + ').');
    return j;
  }
  const finish = (appKey, verifier, code) => form({ code: code.trim(), grant_type: 'authorization_code', code_verifier: verifier, client_id: appKey });

  function client(appKey, refreshToken, first) {
    let access = first && first.access_token, exp = first ? Date.now() + ((first.expires_in || 3600) - 60) * 1000 : 0;
    async function token() {
      if (!access || Date.now() > exp) {
        const j = await form({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: appKey });
        access = j.access_token; exp = Date.now() + ((j.expires_in || 3600) - 60) * 1000;
      }
      return access;
    }
    async function call(url, init, retry = true) {
      const tok = await token(); let res;
      try { res = await fetch(url, { ...init, headers: { ...init.headers, Authorization: 'Bearer ' + tok } }); } catch (e) { throw offline(); }
      if (res.status === 401 && retry) { access = null; return call(url, init, false); }
      if (res.status === 401) throw new Error('Dropbox no longer accepts this device. Connect Dropbox again in Settings.');
      if (res.status === 429 || res.status >= 500) throw new Error('Dropbox is busy. Sync will try again shortly.');
      return res;
    }
    // Dropbox wants this header in plain ASCII
    const arg = o => JSON.stringify(o).replace(/[\u007f-￿]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
    const tag = async res => String((await res.json().catch(() => ({}))).error_summary || res.status);
    const rpc = (name, body) => call(API + name, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

    async function revOf(path) {
      const res = await rpc('files/get_metadata', { path });
      if (res.status === 409) { const t = await tag(res); if (t.startsWith('path/not_found')) return null; throw new Error('Dropbox refused the request (' + t + ').'); }
      if (!res.ok) throw new Error('Dropbox refused the request (' + res.status + ').');
      return (await res.json()).rev || null;
    }
    async function download(path) {
      const res = await call(CONTENT + 'files/download', { method: 'POST', headers: { 'Dropbox-API-Arg': arg({ path }) } });
      if (res.status === 409) { const t = await tag(res); if (t.startsWith('path/not_found')) return null; throw new Error('Dropbox refused the download (' + t + ').'); }
      if (!res.ok) throw new Error('Dropbox refused the download (' + res.status + ').');
      return new Uint8Array(await res.arrayBuffer());
    }
    async function upload(path, bytes, mode) {
      const res = await call(CONTENT + 'files/upload', { method: 'POST', body: bytes,
        headers: { 'Dropbox-API-Arg': arg({ path, mode, mute: true, strict_conflict: true }), 'Content-Type': 'application/octet-stream' } });
      if (res.status === 409) { const t = await tag(res); if (t.startsWith('path/conflict')) return false; throw new Error('Dropbox refused the upload (' + t + ').'); }
      if (!res.ok) throw new Error('Dropbox refused the upload (' + res.status + ').');
      return true;
    }
    async function folders() {
      const out = [];
      let res = await rpc('files/list_folder', { path: '' });
      for (;;) {
        if (!res.ok) throw new Error('Dropbox refused the request (' + (await tag(res)) + ').');
        const j = await res.json();
        for (const e of j.entries || []) if (e['.tag'] === 'folder') out.push(e.name);
        if (!j.has_more) return out;
        res = await rpc('files/list_folder/continue', { cursor: j.cursor });
      }
    }
    function remote(vaultId) {
      const root = '/' + vaultId + '/';
      return {
        peekRev: () => revOf(root + 'index.json'),
        // ask for the current version first, then fetch exactly that version, so the two can never disagree
        readIndex: async () => {
          const rev = await revOf(root + 'index.json');
          if (!rev) return { index: null, rev: null };
          const bytes = await download('rev:' + rev);
          if (!bytes) return { index: null, rev: null };
          return { index: JSON.parse(td.decode(bytes)), rev };
        },
        writeIndex: (index, rev) => upload(root + 'index.json', te.encode(JSON.stringify(index)), rev ? { '.tag': 'update', update: rev } : 'add'),
        getFile: name => download(root + name),
        putFile: async (name, bytes) => { if (!(await upload(root + name, bytes, 'overwrite'))) throw new Error('Dropbox refused the upload.'); },
        delFile: async name => { await rpc('files/delete_v2', { path: root + name }); },
      };
    }
    return { remote, folders };
  }
  return { begin, finish, client };
})();

// Device-to-device sync over the local network. Two browsers open a direct, encrypted connection
// (WebRTC data channel, no relay servers configured) after exchanging two short pairing codes.
// What travels is the same ciphertext that sits in storage; the merge is the same engine Dropbox uses.
const Peer = (() => {
  const te = new TextEncoder(), td = new TextDecoder();
  const b64url = u8 => VN.b64(u8).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const unb64url = s => VN.unb64(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  async function pipe(bytes, stream) {
    const out = new Response(new Blob([bytes]).stream().pipeThrough(stream));
    return new Uint8Array(await out.arrayBuffer());
  }
  // pairing code = the browser's connection description, compressed. "VN1" marks the format.
  async function pack(desc) {
    const raw = te.encode(JSON.stringify({ t: desc.type, s: desc.sdp }));
    if (typeof CompressionStream === 'undefined') return 'VN0' + b64url(raw);
    return 'VN1' + b64url(await pipe(raw, new CompressionStream('deflate-raw')));
  }
  async function unpack(code) {
    const c = String(code || '').replace(/\s+/g, '');
    try {
      let raw;
      if (c.startsWith('VN1')) raw = await pipe(unb64url(c.slice(3)), new DecompressionStream('deflate-raw'));
      else if (c.startsWith('VN0')) raw = unb64url(c.slice(3));
      else throw 0;
      const o = JSON.parse(td.decode(raw));
      if ((o.t !== 'offer' && o.t !== 'answer') || typeof o.s !== 'string') throw 0;
      return { type: o.t, sdp: o.s };
    } catch (e) { throw new Error('That is not a Vault Notes pairing code. Scan or paste the whole code.'); }
  }
  function gathered(pc) {
    if (pc.iceGatheringState === 'complete') return Promise.resolve();
    return Promise.race([sleep(5000), new Promise(r => pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') r(); }))]);
  }
  // messages are JSON, split into small frames so every browser accepts them
  function wrap(pc, ch) {
    const FRAME = 12000, queues = new Map(), waiters = new Map(), parts = new Map();
    let dead = null, seq = 0;
    const fail = why => { if (dead) return; dead = new Error(why); for (const list of waiters.values()) for (const w of list) w.rej(dead); waiters.clear(); };
    ch.addEventListener('close', () => fail('The connection to the other device closed.'));
    ch.addEventListener('error', () => fail('The connection to the other device was lost.'));
    pc.addEventListener('connectionstatechange', () => { if (['failed', 'closed', 'disconnected'].includes(pc.connectionState)) fail('The connection to the other device was lost.'); });
    ch.addEventListener('message', ev => {
      const s = String(ev.data), a = s.indexOf(':'), b = s.indexOf(':', a + 1), c = s.indexOf(':', b + 1);
      const id = s.slice(0, a), i = +s.slice(a + 1, b), n = +s.slice(b + 1, c);
      const got = parts.get(id) || []; got[i] = s.slice(c + 1); parts.set(id, got);
      if (got.filter(x => x !== undefined).length < n) return;
      parts.delete(id);
      let msg; try { msg = JSON.parse(got.join('')); } catch (e) { return; }
      if (!msg || typeof msg.t !== 'string') return;
      const w = waiters.get(msg.t);
      if (w && w.length) w.shift().res(msg); else { const q = queues.get(msg.t) || []; q.push(msg); queues.set(msg.t, q); }
    });
    return {
      async send(obj) {
        if (dead) throw dead;
        const s = JSON.stringify(obj), id = (++seq).toString(36), n = Math.max(1, Math.ceil(s.length / FRAME));
        for (let i = 0; i < n; i++) {
          while (ch.bufferedAmount > 1 << 20) { if (dead) throw dead; await sleep(15); }
          if (ch.readyState !== 'open') throw dead || new Error('The connection to the other device closed.');
          ch.send(id + ':' + i + ':' + n + ':' + s.slice(i * FRAME, (i + 1) * FRAME));
        }
      },
      next(type) {
        const q = queues.get(type);
        if (q && q.length) return Promise.resolve(q.shift());
        if (dead) return Promise.reject(dead);
        return new Promise((res, rej) => { const list = waiters.get(type) || []; list.push({ res, rej }); waiters.set(type, list); });
      },
      close() { fail('Closed.'); try { ch.close(); } catch (e) {} try { pc.close(); } catch (e) {} },
    };
  }
  const opened = (pc, ch) => new Promise((res, rej) => {
    if (ch.readyState === 'open') return res(wrap(pc, ch));
    ch.addEventListener('open', () => res(wrap(pc, ch)));
    setTimeout(() => rej(new Error('The two devices could not reach each other. Check they are on the same WiFi and that it is not a guest network.')), 45000);
  });
  const supported = () => typeof RTCPeerConnection !== 'undefined';

  // first device: makes the invitation
  async function offer() {
    const pc = new RTCPeerConnection({ iceServers: [] });
    const ch = pc.createDataChannel('vault-notes', { ordered: true });
    await pc.setLocalDescription(await pc.createOffer()); await gathered(pc);
    let link = null;
    return { code: await pack(pc.localDescription), cancel: () => { try { pc.close(); } catch (e) {} },
      async accept(reply) {
        const d = await unpack(reply);
        if (d.type !== 'answer') throw new Error('That is the first code again. Scan the reply code shown on the other device.');
        await pc.setRemoteDescription(d); link = await opened(pc, ch); return link;
      } };
  }
  // second device: reads the invitation, produces the reply
  async function answer(code) {
    const d = await unpack(code);
    if (d.type !== 'offer') throw new Error('That is a reply code. Scan the first code, from the device that chose "Show a code".');
    const pc = new RTCPeerConnection({ iceServers: [] });
    const chan = new Promise(res => pc.addEventListener('datachannel', e => res(e.channel)));
    await pc.setRemoteDescription(d); await pc.setLocalDescription(await pc.createAnswer()); await gathered(pc);
    return { code: await pack(pc.localDescription), cancel: () => { try { pc.close(); } catch (e) {} },
      link: Promise.race([chan.then(ch => opened(pc, ch)), sleep(300000).then(() => { throw new Error('The other device never connected.'); })]) };
  }

  // ---- the exchange itself: both sides run this at the same time ----
  // hello (optional): the other side's greeting if it was already read, as when a vault is being received for the first time.
  async function exchange(ctx, link, hello) {
    const { store, vault } = ctx;
    const mine = await store.manifest(vault.id);
    await link.send({ t: 'hello', proto: 1, vaultId: vault.id, device: ctx.device, meta: VN.metaOut(vault), items: mine });
    hello = hello || await link.next('hello');
    if (hello.proto !== 1) throw new Error('The other device is running a different version of the app.');
    if (hello.vaultId !== vault.id) throw new Error('The other device has a different vault open. Open the same vault on both.');
    if (!Array.isArray(hello.items)) throw new Error('The other device sent something unexpected.');
    const lm = new Map(mine.map(m => [m.id, m]));
    const want = hello.items.filter(r => {
      const l = lm.get(r.id);
      if (!l) return true;
      if (l.mt === r.mt && String(l.dv) === String(r.dv)) return false;
      return Sync.newer(r, l) || (l.type === 'note' && r.type === 'note');
    }).map(r => String(r.id));
    await link.send({ t: 'want', ids: want });
    const got = new Map();
    const serve = (async () => {
      const w = await link.next('want'); let batch = [], size = 0, n = 0;
      for (const id of Array.isArray(w.ids) ? w.ids : []) {
        const rec = await store.get(String(id)); if (!rec || rec.vaultId !== vault.id) continue;
        batch.push(VN.itemOut(rec)); size += rec.ct ? rec.ct.length : 200; n++;
        if (size > 400000) { await link.send({ t: 'items', items: batch }); batch = []; size = 0; }
      }
      await link.send({ t: 'items', items: batch, last: true });
      return n;
    })();
    const collect = (async () => {
      for (;;) { const m = await link.next('items'); for (const o of m.items || []) { try { const r = VN.itemIn(o, vault.id); got.set(r.id, r); } catch (e) {} } if (m.last) return; }
    })();
    const [sent] = await Promise.all([serve, collect]);
    const entries = hello.items.map(r => ({ id: String(r.id), vaultId: vault.id, type: r.type, mt: r.mt, dv: String(r.dv) }));
    let rmeta = null; try { rmeta = VN.metaIn(vault.id, hello.meta); } catch (e) {}
    const stats = await Sync.mergeRemote(ctx, rmeta, entries, 'peer:' + hello.device, async e => got.get(e.id) || null);
    await Sync.recordBase(ctx, 'peer:' + hello.device);
    stats.pushed = sent;
    try { await link.send({ t: 'bye' }); await Promise.race([link.next('bye'), sleep(4000)]); } catch (e) {}
    return stats;
  }
  return { supported, offer, answer, exchange, pack, unpack };
})();
