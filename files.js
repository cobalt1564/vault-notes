// Vault Notes "Files": an encrypted archive format that is written and read as a stream,
// so large files never have to fit in memory. Passphrase only (no Secret Key), because an
// archive is meant to be opened on another machine.
//
// Layout:  "VNFILES1" | u32 header length | header JSON | chunk, chunk, ... final chunk
//   chunk: u32 length | AES-256-GCM ciphertext of up to 1 MiB of the (optionally compressed) contents
//   Each chunk's nonce is a random 4-byte prefix + a 64-bit counter; its authenticated data is the
//   hash of the header plus a "this is the last chunk" flag, so reordering, cutting short or
//   swapping the header are all detected.
// Contents: "VNI1" | u32 list length | JSON list of {path, size, modified} | every file's bytes in order.
//   File names, sizes and count are therefore inside the encryption.
const Arc = (() => {
  const MAGIC = 'VNFILES1', INNER = 'VNI1', CHUNK = 1 << 20;
  const te = new TextEncoder(), td = new TextDecoder(), subtle = globalThis.crypto.subtle;
  const u32 = n => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n); return b; };
  const rd32 = b => new DataView(b.buffer, b.byteOffset, 4).getUint32(0);
  function join(parts, len) {
    if (parts.length === 1 && parts[0].length === len) return parts[0];
    const out = new Uint8Array(len); let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }
  const cat = (...a) => join(a, a.reduce((n, x) => n + x.length, 0));
  // keeps a stored path inside the folder it is extracted to, on any operating system
  function safePath(p) {
    const segs = String(p || '').split(/[\\/]+/).map(s => s.replace(/[<>:"|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, '').trim()).filter(s => s && s !== '.' && s !== '..');
    return segs.length ? segs.join('/').slice(0, 1000) : 'file';
  }
  // hands out exact byte counts from a stream that arrives in pieces of any size
  function byteReader(iter) {
    const it = iter[Symbol.asyncIterator]();
    let parts = [], have = 0, ended = false;
    const fill = async n => { while (have < n && !ended) { const r = await it.next(); if (r.done) ended = true; else if (r.value.length) { parts.push(r.value); have += r.value.length; } } };
    return {
      async take(n) {
        await fill(n);
        const want = Math.min(n, have), out = []; let got = 0;
        while (got < want) {
          const p = parts[0], need = want - got;
          if (p.length <= need) { out.push(p); got += p.length; parts.shift(); } else { out.push(p.subarray(0, need)); parts[0] = p.subarray(need); got += need; }
        }
        have -= want;
        return join(out, want);
      },
      async more() { await fill(1); return have > 0; },
    };
  }
  // runs a stream of pieces through a browser transform (compression) and gives back a stream of pieces
  function through(src, transform) {
    const it = src[Symbol.asyncIterator]();
    const rs = new ReadableStream({
      async pull(c) { try { const r = await it.next(); if (r.done) c.close(); else c.enqueue(r.value); } catch (e) { c.error(e); } },
      cancel() { if (it.return) it.return(); },
    });
    const reader = rs.pipeThrough(transform).getReader();
    return (async function* () { for (;;) { const { value, done } = await reader.read(); if (done) return; yield value; } })();
  }
  async function keyFor(pass, kdf) {
    const stretched = await VN.stretch(pass, kdf);
    const hk = await subtle.importKey('raw', stretched, 'HKDF', false, ['deriveKey']); stretched.fill(0);
    return subtle.deriveKey({ name: 'HKDF', hash: 'SHA-512', salt: kdf.salt, info: te.encode('vaultnotes/files/v1') }, hk, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  function nonce(prefix, counter) { const iv = new Uint8Array(12); iv.set(prefix, 0); new DataView(iv.buffer).setBigUint64(4, BigInt(counter)); return iv; }
  const aad = (base, final) => cat(base, new Uint8Array([final ? 1 : 0]));

  // files: [{ path, size, mtime, stream() -> async iterable of Uint8Array }]. Yields the archive piece by piece.
  async function* seal(files, pass, opts = {}) {
    const kdf = { ...VN.defaultKdf(), ...(opts.kdf || {}), salt: VN.rand(16) }, np = VN.rand(4);
    const z = opts.compress !== false && typeof CompressionStream !== 'undefined';
    const hdr = te.encode(JSON.stringify({ v: 1, kdf: { ...kdf, salt: VN.b64(kdf.salt) }, z: z ? 1 : 0, cs: CHUNK, np: VN.b64(np) }));
    const key = await keyFor(pass, kdf), base = new Uint8Array(await subtle.digest('SHA-256', hdr));
    yield cat(te.encode(MAGIC), u32(hdr.length), hdr);
    const list = te.encode(JSON.stringify({ files: files.map(f => ({ p: safePath(f.path), s: f.size, m: f.mtime || 0 })) }));
    async function* plain() {
      yield cat(te.encode(INNER), u32(list.length), list);
      for (const f of files) {
        let n = 0;
        for await (const piece of f.stream()) { n += piece.length; if (opts.onProgress) opts.onProgress(piece.length); yield piece; }
        if (n !== f.size) throw new Error('"' + f.path + '" changed while it was being read. Nothing usable was written.');
      }
    }
    const rd = byteReader(z ? through(plain(), new CompressionStream('deflate-raw')) : plain());
    let cur = await rd.take(CHUNK), counter = 0;
    for (;;) {
      const final = !(await rd.more());
      const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv: nonce(np, counter++), additionalData: aad(base, final) }, key, cur));
      yield cat(u32(ct.length), ct);
      if (final) return;
      cur = await rd.take(CHUNK);
    }
  }

  // source: async iterable of the archive's bytes. sink.file({path, size, mtime}) -> { write(bytes), close() }.
  async function open(source, pass, sink, opts = {}) {
    const rd = byteReader(source);
    const head = await rd.take(12);
    if (head.length < 12 || td.decode(head.subarray(0, 8)) !== MAGIC) throw new Error('This is not a Vault Notes encrypted file.');
    const hl = rd32(head.subarray(8)); if (hl > 4096) throw new Error('This is not a Vault Notes encrypted file.');
    const hdr = await rd.take(hl); let h;
    try { h = JSON.parse(td.decode(hdr)); } catch (e) { throw new Error('This is not a Vault Notes encrypted file.'); }
    if (h.v !== 1) throw new Error('This file was made by a newer version of the app.');
    const k = h.kdf || {};
    if (!(h.cs > 0 && h.cs <= 1 << 24) || (k.m && !(k.m <= 1048576 && k.t <= 16 && k.p <= 4)) || (k.iter && !(k.iter <= 10000000))) throw new Error('This file asks for settings outside what the app accepts.');
    const key = await keyFor(pass, { ...k, salt: VN.unb64(k.salt) }), np = VN.unb64(h.np), base = new Uint8Array(await subtle.digest('SHA-256', hdr));
    async function* plain() {
      for (let counter = 0; ; counter++) {
        const lb = await rd.take(4); if (lb.length < 4) throw new Error('The file is incomplete.');
        const len = rd32(lb); if (len < 16 || len > h.cs + 16) throw new Error('The file is damaged.');
        const ct = await rd.take(len); if (ct.length < len) throw new Error('The file is incomplete.');
        const final = !(await rd.more()); let pt;
        try { pt = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: nonce(np, counter), additionalData: aad(base, final) }, key, ct)); }
        catch (e) { throw new Error(counter === 0 ? 'Wrong passphrase, or the file is damaged.' : final ? 'The file is incomplete or was altered.' : 'The file is damaged or was altered.'); }
        if (opts.onProgress) opts.onProgress(len + 4);
        yield pt;
        if (final) return;
      }
    }
    const ir = byteReader(h.z ? through(plain(), new DecompressionStream('deflate-raw')) : plain());
    const ih = await ir.take(8);
    if (ih.length < 8 || td.decode(ih.subarray(0, 4)) !== INNER) throw new Error('The file is damaged.');
    const ll = rd32(ih.subarray(4)); if (ll > 64 << 20) throw new Error('The file is damaged.');
    const list = JSON.parse(td.decode(await ir.take(ll))), seen = new Set(), done = [];
    let w = null;
    try {
      for (const f of list.files) {
        let path = safePath(f.p); for (let i = 2; seen.has(path.toLowerCase()); i++) path = safePath(f.p).replace(/(\.[^./]*)?$/, ' (' + i + ')$1');
        seen.add(path.toLowerCase());
        w = await sink.file({ path, size: f.s, mtime: f.m });
        let left = f.s;
        while (left > 0) {
          const piece = await ir.take(Math.min(left, 1 << 18));
          if (!piece.length) throw new Error('The file is incomplete.');
          await w.write(piece); left -= piece.length;
        }
        await w.close(); w = null; done.push(path);
      }
      while ((await ir.take(1 << 16)).length) { /* read to the end so the final chunk is checked */ }
    } catch (e) {
      if (w && w.abort) { try { await w.abort(); } catch (x) {} }      // never leave a half-written file behind
      e.extracted = done; throw e;
    }
    return done;
  }

  // A fingerprint of a byte stream that can be computed as the bytes go past: SHA-256 of each 1 MiB piece, then SHA-256 of those.
  function fingerprint() {
    const P = 1 << 20; let parts = [], len = 0, total = 0; const digests = [];
    const flush = async () => { digests.push(new Uint8Array(await subtle.digest('SHA-256', join(parts, len)))); parts = []; len = 0; };
    return {
      async push(u8) {
        total += u8.length;
        for (let off = 0; off < u8.length;) { const n = Math.min(P - len, u8.length - off); parts.push(u8.subarray(off, off + n)); len += n; off += n; if (len === P) await flush(); }
      },
      async done() { if (len || !digests.length) await flush(); return VN.b64(new Uint8Array(await subtle.digest('SHA-256', join(digests, digests.length * 32)))) + ':' + total; },
    };
  }
  return { seal, open, safePath, fingerprint, byteReader, CHUNK };
})();
if (typeof module !== 'undefined') module.exports = Arc;
