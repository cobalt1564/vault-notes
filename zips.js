// Standard zip files, for when an archive has to open in other software.
// Uses zip.js (BSD-3-Clause) with the browser's own compression; no background workers.
// Zip's password scheme (AES-256 with PBKDF2-SHA1, 1000 rounds) is much weaker against guessing
// than the Vault Notes format, and it leaves file names readable unless the zip is wrapped in another.
const Zips = (() => {
  const lib = () => { const z = globalThis.zip; z.configure({ useWebWorkers: false }); return z; };
  const BIG = 3.5 * 1024 * 1024 * 1024;
  function readable(src, onProgress) {
    const it = src[Symbol.asyncIterator]();
    return new ReadableStream({
      async pull(c) { try { const r = await it.next(); if (r.done) c.close(); else { if (onProgress) onProgress(r.value.length); c.enqueue(r.value); } } catch (e) { c.error(e); } },
      cancel() { if (it.return) it.return(); },
    });
  }
  // files: [{ path, size, mtime, stream() }]   out: { write(bytes) }
  // opts: { pass, hide, compress, onProgress }. hide wraps a plain zip inside an encrypted one so names are not readable.
  async function make(files, out, opts = {}) {
    const z = lib(), level = opts.compress === false ? 0 : 6;
    const total = files.reduce((n, f) => n + f.size, 0), zip64 = total > BIG || files.length > 60000;
    const sink = new WritableStream({ write: c => out.write(c) });
    const add = async (w, f) => { await w.add(Arc.safePath(f.path), readable(f.stream(), opts.onProgress), { lastModDate: new Date(f.mtime || Date.now()), zip64: zip64 || f.size > BIG }); };
    if (opts.pass && opts.hide) {
      const pipe = new TransformStream();
      const outer = new z.ZipWriter(sink, { password: opts.pass, encryptionStrength: 3, level: 0, zip64 });
      const carried = outer.add('contents.zip', pipe.readable, { zip64 });
      const inner = new z.ZipWriter(pipe.writable, { level, zip64 });
      try { for (const f of files) await add(inner, f); await inner.close(); await carried; }
      catch (e) { carried.catch(() => {}); throw e; }
      await outer.close();
    } else {
      const w = new z.ZipWriter(sink, opts.pass ? { password: opts.pass, encryptionStrength: 3, level, zip64 } : { level, zip64 });
      for (const f of files) await add(w, f);
      await w.close();
    }
  }
  // Looks inside a zip without extracting. Returns { entries, encrypted, count, size }.
  async function inspect(blob) {
    const z = lib();
    let entries;
    try { entries = (await new z.ZipReader(new z.BlobReader(blob)).getEntries()).filter(e => !e.directory); }
    catch (e) {
      if (/unsafe filename/i.test((e && e.message) || '')) throw new Error('This zip was refused: it contains a file name built to land outside the folder it is opened into.');
      throw new Error('This zip file could not be read. It may be damaged, or not a zip file.');
    }
    return { entries, encrypted: entries.some(e => e.encrypted), count: entries.length, size: entries.reduce((n, e) => n + (e.uncompressedSize || 0), 0),
      wrapped: entries.length === 1 && entries[0].encrypted && /\.zip$/i.test(entries[0].filename) };
  }
  const wrongPass = e => /password/i.test((e && e.message) || '');
  // info: from inspect(). pass: null when not encrypted. sink.file(meta) -> { write, close, abort }.
  // confirms the passphrase without extracting anything
  async function check(info, pass) {
    const enc = info.entries.find(e => e.encrypted); if (!enc) return;
    try { await enc.getData(new WritableStream(), { password: pass || '', checkPasswordOnly: true }); }
    catch (e) { throw new Error(wrongPass(e) ? 'Wrong passphrase.' : 'This zip uses a kind of protection the app cannot open.'); }
  }
  async function extract(info, pass, sink, opts = {}) {
    const z = lib(); let { entries } = info;
    await check(info, pass);
    if (info.wrapped) {   // "names hidden" layout: the single encrypted entry is itself a zip
      const blob = await entries[0].getData(new z.BlobWriter(), { password: pass });
      let inner = null; try { inner = await inspect(blob); } catch (e) {}
      if (inner && !inner.encrypted) { entries = inner.entries; pass = null; }
    }
    const seen = new Set(), done = []; let w = null;
    try {
      for (const e of entries) {
        let path = Arc.safePath(e.filename); for (let i = 2; seen.has(path.toLowerCase()); i++) path = Arc.safePath(e.filename).replace(/(\.[^./]*)?$/, ' (' + i + ')$1');
        seen.add(path.toLowerCase());
        w = await sink.file({ path, size: e.uncompressedSize || 0, mtime: e.lastModDate ? +e.lastModDate : 0 });
        const writer = w;
        await e.getData(new WritableStream({ async write(c) { if (opts.onProgress) opts.onProgress(c.length); await writer.write(c); } }), { password: e.encrypted ? pass : undefined });
        await w.close(); w = null; done.push(path);
      }
    } catch (e) {
      if (w && w.abort) { try { await w.abort(); } catch (x) {} }
      const err = new Error(wrongPass(e) ? 'Wrong passphrase.' : 'The zip file is damaged: ' + ((e && e.message) || 'unreadable contents') + '.'); err.extracted = done; throw err;
    }
    return done;
  }
  return { make, inspect, check, extract };
})();
if (typeof module !== 'undefined') module.exports = Zips;
