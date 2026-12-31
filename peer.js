// Device-to-device sync over the local network. Two browsers open a direct, encrypted connection
// (WebRTC data channel, no relay servers configured) after exchanging two short pairing codes.
// Inside that connection everything is encrypted once more with a key agreed by ML-KEM-768, so that a recording of the traffic
// stays closed even if a quantum computer one day breaks the browser's own encryption.
// What travels is the same ciphertext that sits in storage; the merge is the same engine Dropbox uses.
const Peer = (() => {
  const KEM = globalThis.MLKEM || (typeof MLKEM !== 'undefined' ? MLKEM : null);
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
    const raw = te.encode(JSON.stringify({ t: desc.type, s: desc.sdp, ...(KEM ? { k: 1 } : {}) }));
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
      return { type: o.t, sdp: o.s, k: o.k === 1 };
    } catch (e) { throw new Error('That is not a Vault Notes pairing code. Scan or paste the whole code.'); }
  }
  function gathered(pc) {
    if (pc.iceGatheringState === 'complete') return Promise.resolve();
    return Promise.race([sleep(5000), new Promise(r => pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') r(); }))]);
  }
  // messages are JSON, split into small frames so every browser accepts them
  // `role` is 'offer' or 'answer' when both sides know the extra layer (each says so in its pairing code), otherwise null.
  function wrap(pc, ch, role) {
    const FRAME = 12000, queues = new Map(), waiters = new Map(), parts = new Map();
    let dead = null, seq = 0, tap = null; const closers = [];
    try { ch.binaryType = 'arraybuffer'; } catch (e) {}
    // a short record of what the connection went through, so a drop on a real device can be explained afterwards
    const log = [], note = s => { log.push({ at: Date.now(), s }); if (log.length > 40) log.shift(); };
    const seen = () => note(document.hidden ? 'this app went into the background' : 'this app came back to the front');
    note('connected'); if (typeof document !== 'undefined') document.addEventListener('visibilitychange', seen);
    const fail = why => {
      if (dead) return; dead = new Error(why); note('ended: ' + why);
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', seen);
      for (const list of waiters.values()) for (const w of list) w.rej(dead); waiters.clear(); for (const f of closers) { try { f(dead); } catch (e) {} }
      // close our side properly, so the other device sees the end too instead of believing it is still connected
      try { ch.close(); } catch (e) {} try { pc.close(); } catch (e) {}
    };
    // ---- the extra layer ----
    // The offering side sends a fresh ML-KEM public key, the other answers with a secret sealed to it. Each direction then has its own
    // AES-256-GCM key and counts its frames, so none can be dropped, repeated or reordered unnoticed. Frames go through one chain each way,
    // because encryption is not instant and they have to stay in order.
    let sealed = null, rx = Promise.resolve(), tx = Promise.resolve(), kp = null, isReady, notReady; const ready = new Promise((a, b) => { isReady = a; notReady = b; }); ready.catch(() => {});
    const iv = n => { const v = new Uint8Array(12); new DataView(v.buffer).setBigUint64(4, BigInt(n)); return v; };
    const agree = async (ss, pk, ct) => {
      const h = async b => new Uint8Array(await crypto.subtle.digest('SHA-256', b)), bind = await checkValue(pc, true) || new Uint8Array(32), a = await h(pk), c = await h(ct);
      const hk = await crypto.subtle.importKey('raw', ss, 'HKDF', false, ['deriveKey']), info = s => { const l = te.encode('vaultnotes link v2|' + s + '|'), o = new Uint8Array(l.length + 64); o.set(l); o.set(a, l.length); o.set(c, l.length + 32); return o; };
      const key = s => crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: bind, info: info(s) }, hk, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
      const o = await key('offer'), n = await key('answer'); sealed = { out: role === 'offer' ? o : n, in: role === 'offer' ? n : o, sent: 0, got: 0 }; note('extra encryption layer on'); isReady();
    };
    const raw = async data => {        // everything that leaves goes through here
      if (!sealed) return ch.send(data);
      const text = typeof data === 'string', body = text ? te.encode(data) : data, plain = new Uint8Array(body.length + 1); plain[0] = text ? 0 : 1; plain.set(body, 1);
      const mine = tx.then(async () => { const c = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv(sealed.sent++) }, sealed.out, plain); if (dead) throw dead; if (ch.readyState !== 'open') throw new Error('The connection to the other device closed.'); ch.send(c); });
      tx = mine.catch(() => {}); return mine;
    };
    const early = async data => {      // the two handshake messages, before the layer is on
      let m; try { m = JSON.parse(data); } catch (e) { return false; }
      if (role === 'answer' && m.pk && !sealed) { const pk = VN.unb64(m.pk), k = KEM.encapsulate(pk); ch.send(JSON.stringify({ ct: VN.b64(k.cipherText) })); await agree(k.sharedSecret, pk, k.cipherText); return true; }
      if (role === 'offer' && m.ct && kp && !sealed) { const ct = VN.unb64(m.ct), ss = KEM.decapsulate(ct, kp.secretKey), pk = kp.publicKey; kp = null; await agree(ss, pk, ct); return true; }
      return false;
    };
    const incoming = async data => {
      if (dead) return;
      if (role && !sealed) { if (typeof data === 'string' && await early(data)) return; throw new Error('The two devices could not agree on encryption.'); }
      if (role) {
        if (typeof data === 'string') throw new Error('The connection sent something unencrypted and was closed.');
        let p; try { p = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv(sealed.got++) }, sealed.in, data)); } catch (e) { throw new Error('Something on the connection was altered, so it was closed.'); }
        data = p[0] === 0 ? td.decode(p.subarray(1)) : p.slice(1).buffer;
      }
      deliver(data);
    };
    pc.addEventListener('iceconnectionstatechange', () => note('network path: ' + pc.iceConnectionState));
    ch.addEventListener('close', () => rx.then(() => fail('The other device closed the connection, or its page was closed or reloaded.')));
    ch.addEventListener('error', () => rx.then(() => fail('The connection to the other device was lost.')));
    // "disconnected" is often a brief hiccup (a phone opening its photo picker, a WiFi blip) that mends itself, so give it time
    let wobble = null;
    pc.addEventListener('connectionstatechange', () => {
      const st = pc.connectionState; clearTimeout(wobble); if (!dead) note('connection: ' + st + (st === 'disconnected' ? ' (waiting up to 45 seconds for it to recover)' : ''));
      if (st === 'failed' || st === 'closed') fail('The connection to the other device was lost.');
      else if (st === 'disconnected') wobble = setTimeout(() => { if (pc.connectionState !== 'connected') fail('The connection to the other device was lost.'); }, 45000);
    });
    ch.addEventListener('message', ev => { if (role) rx = rx.then(() => incoming(ev.data)).catch(e => { notReady(e); fail((e && e.message) || 'The connection to the other device was lost.'); }); else deliver(ev.data); });
    const deliver = data => {
      if (typeof data !== 'string') { if (tap) tap(new Uint8Array(data)); return; }       // raw file data
      const s = data, a = s.indexOf(':'), b = s.indexOf(':', a + 1), c = s.indexOf(':', b + 1);
      const id = s.slice(0, a), i = +s.slice(a + 1, b), n = +s.slice(b + 1, c);
      const got = parts.get(id) || []; got[i] = s.slice(c + 1); parts.set(id, got);
      if (got.filter(x => x !== undefined).length < n) return;
      parts.delete(id);
      let msg; try { msg = JSON.parse(got.join('')); } catch (e) { return; }
      if (!msg || typeof msg.t !== 'string') return;
      if (tap) { tap(msg); return; }
      const w = waiters.get(msg.t);
      if (w && w.length) w.shift().res(msg); else { const q = queues.get(msg.t) || []; q.push(msg); queues.set(msg.t, q); }
    };
    closers.push(e => notReady(e));
    if (role) { setTimeout(() => notReady(new Error('The two devices could not agree on encryption. Reload the app on both and try again.')), 20000); if (role === 'offer') { kp = KEM.keygen(); ch.send(JSON.stringify({ pk: VN.b64(kp.publicKey) })); } } else isReady();
    return {
      ready, pq: !!role,
      async send(obj) {
        if (dead) throw dead;
        const s = JSON.stringify(obj), id = (++seq).toString(36), n = Math.max(1, Math.ceil(s.length / FRAME));
        for (let i = 0; i < n; i++) {
          while (ch.bufferedAmount > 1 << 20) { if (dead) throw dead; await sleep(15); }
          if (ch.readyState !== 'open') throw dead || new Error('The connection to the other device closed.');
          await raw(id + ':' + i + ':' + n + ':' + s.slice(i * FRAME, (i + 1) * FRAME));
        }
      },
      next(type) {
        const q = queues.get(type);
        if (q && q.length) return Promise.resolve(q.shift());
        if (dead) return Promise.reject(dead);
        return new Promise((res, rej) => { const list = waiters.get(type) || []; list.push({ res, rej }); waiters.set(type, list); });
      },
      // file transfer: every message, text or raw, is handed to one listener in the order it arrived
      // Anything that arrived before the listener was attached (the other side's greeting can beat it by a moment) is handed over first.
      listen(fn) { tap = fn; const early = [...queues.values()].flat(); queues.clear(); for (const m of early) fn(m); },
      onclose(fn) { if (dead) fn(dead); else closers.push(fn); },
      async sendBytes(u8) {
        while (ch.bufferedAmount > 1 << 20) { if (dead) throw dead; await sleep(4); }
        if (dead || ch.readyState !== 'open') throw dead || new Error('The connection to the other device closed.');
        await raw(u8);
      },
      get open() { return !dead && ch.readyState === 'open'; }, log,       // false as soon as the browser starts closing it, a moment before fail() hears
      close() { fail('Closed.'); },
      drop() { fail('The connection to the other device was lost.'); },          // ends the link the way a network fault would
    };
  }
  const opened = (pc, ch, role) => new Promise((res, rej) => {
    const go = () => { const l = wrap(pc, ch, role); l.ready.then(() => res(l), e => { l.close(); rej(e); }); };
    if (ch.readyState === 'open') return go();
    ch.addEventListener('open', go);
    setTimeout(() => rej(new Error('The two devices could not reach each other. Check they are on the same WiFi and that it is not a guest network.')), 45000);
  });
  // Each side's connection is tied to a one-off certificate, and each side is told the other's fingerprint in the pairing code.
  // Hashing the two fingerprints gives a value that is the same on both devices only if nobody swapped a code on the way.
  // Whether the extra layer is on goes in as well, so quietly removing it from a pairing code shows up like a swapped code would.
  async function checkValue(pc, pq) {
    const fp = d => (((d && d.sdp) || '').match(/a=fingerprint:\S+\s+([0-9A-Fa-f:]+)/) || [])[1];
    const a = fp(pc.localDescription), b = fp(pc.remoteDescription); if (!a || !b) return null;
    return new Uint8Array(await crypto.subtle.digest('SHA-256', te.encode('vaultnotes pairing|' + [a.toUpperCase(), b.toUpperCase()].sort().join('|') + (pq ? '|k1' : ''))));
  }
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
        await pc.setRemoteDescription(d); const role = d.k && KEM ? 'offer' : null; link = await opened(pc, ch, role); link.check = await checkValue(pc, !!role); return link;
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
      link: Promise.race([chan.then(ch => opened(pc, ch, d.k && KEM ? 'answer' : null)).then(async l => { l.check = await checkValue(pc, l.pq); return l; }), sleep(300000).then(() => { throw new Error('The other device never connected.'); })]) };
  }

  // ---- the exchange itself: both sides run this at the same time ----
  // hello (optional): the other side's greeting if it was already read, as when a vault is being received for the first time.
  // `who` (optional) is { id, name, known(id) }: how this device introduces itself, and the pairing secret it already shares with a device.
  // Each side proves it holds the vault's key, over this very connection, so nobody can sit in the middle unnoticed.
  async function exchange(ctx, link, hello, who, waitMs) {
    const { store, vault } = ctx, nonce = VN.b64(VN.rand(32));
    const mac = async (...parts) => VN.b64(new Uint8Array(await crypto.subtle.sign('HMAC', ctx.session.macKey, te.encode(['direct', vault.id, link.check ? VN.b64(link.check) : '', ...parts].join('|')))));
    await Sync.settle(ctx);
    const mine = await store.manifest(vault.id), early = !!hello;
    await link.send({ t: 'hello', proto: 1, clock: Date.now(), ...(Sync.known() ? { now: Sync.now() } : {}), vaultId: vault.id, device: ctx.device, meta: VN.metaOut(vault), items: mine,
      ...(who && link.check ? { id: who.id, name: who.name, nonce, proof: await mac('hello', ctx.device, who.id, nonce) } : {}) });
    hello = hello || await Promise.race([link.next('hello'), ...(waitMs ? [sleep(waitMs).then(() => { throw new Error('The other device did not answer.'); })] : []),
      link.next('x-hello').then(() => { throw new Error('The other device is in the Files tab. To sync a vault, choose "Sync with another device" in the vault\'s settings there.'); })]);
    if (hello.proto !== 1) throw new Error('The other device is running a different version of the app.');
    if (hello.vaultId !== vault.id) throw new Error('The other device has a different vault open. Open the same vault on both.');
    if (!Array.isArray(hello.items)) throw new Error('The other device sent something unexpected.');
    let peer = null;
    if (who && link.check && hello.proof) {
      if (!/^[a-z0-9]{6,40}$/.test(String(hello.id)) || hello.id === who.id || hello.nonce === nonce || hello.proof !== await mac('hello', hello.device, hello.id, hello.nonce)) throw new Error('The other device could not prove it holds this vault. Someone may be in the middle, so nothing was sent.');
      peer = { id: hello.id, name: String(hello.name || '').replace(/[\x00-\x1f]/g, '').trim().slice(0, 40) || 'Another device', secret: null };
    }
    // a greeting that has just arrived can tell this device the time, if the other one has it from the relay or Dropbox
    let apart = 0; if (!early && !Sync.known()) { if (hello.now) Sync.time(hello.now); else if (hello.clock) apart = Math.round((Date.now() - hello.clock) / 60e3); }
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
    stats.pushed = sent; if (Math.abs(apart) >= 5) stats.apart = apart;
    if (peer) {        // do both still share the same pairing secret? if not, both work out the same new one
      const have = who.known(peer.id), tag = have ? await mac('pk', have) : '';
      await link.send({ t: 'pk', tag }); const other = await Promise.race([link.next('pk'), sleep(15000).then(() => { throw new Error('The other device stopped answering.'); })]);
      if (!tag || other.tag !== tag) peer.secret = await mac('pair', ...[nonce, hello.nonce].sort(), ...[who.id, peer.id].sort());
      stats.peer = peer;
    }
    try { await link.send({ t: 'bye' }); await Promise.race([link.next('bye'), sleep(4000)]); } catch (e) {}
    return stats;
  }
  return { supported, offer, answer, exchange, pack, unpack };
})();
if (typeof module !== 'undefined') module.exports = Peer;
