// Removes hidden details from photos without re-compressing them: the picture data is copied byte for byte
// and only the descriptive blocks around it are dropped. Handles JPEG, PNG and WebP.
const ImgClean = (() => {
  const str = (b, o, n) => String.fromCharCode(...b.subarray(o, o + n));
  const cat = parts => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
  const kind = b => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 ? 'jpeg' : b.length > 8 && str(b, 1, 3) === 'PNG' && b[0] === 0x89 ? 'png' : b.length > 12 && str(b, 0, 4) === 'RIFF' && str(b, 8, 4) === 'WEBP' ? 'webp' : null;

  // reads the few EXIF facts worth reporting, and the rotation flag that must be kept so the photo stays upright
  function readExif(t) {            // t: the TIFF block inside an Exif segment
    const info = { orientation: 0, gps: false, camera: '', date: false };
    try {
      const le = str(t, 0, 2) === 'II'; if (!le && str(t, 0, 2) !== 'MM') return info;
      const dv = new DataView(t.buffer, t.byteOffset, t.byteLength), u16 = o => dv.getUint16(o, le), u32 = o => dv.getUint32(o, le);
      const ascii = (o, n) => { let s = ''; for (let i = o; i < Math.min(o + n, t.length) && t[i]; i++) s += String.fromCharCode(t[i]); return s.replace(/[^\x20-\x7e]/g, '').trim(); };
      const ifd = u32(4), count = u16(ifd); let make = '', model = '';
      for (let i = 0; i < Math.min(count, 200); i++) {
        const e = ifd + 2 + i * 12, tag = u16(e), n = u32(e + 4), val = n > 4 ? u32(e + 8) : e + 8;
        if (tag === 0x0112) info.orientation = u16(e + 8);
        else if (tag === 0x8825) info.gps = true;
        else if (tag === 0x010f) make = ascii(val, n);
        else if (tag === 0x0110) model = ascii(val, n);
        else if (tag === 0x0132 || tag === 0x8769) info.date = true;
      }
      info.camera = (model.toLowerCase().startsWith(make.toLowerCase()) ? model : (make + ' ' + model)).trim().slice(0, 60);
    } catch (e) {}
    return info;
  }
  const orientationSegment = o => new Uint8Array([0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, o, 0, 0, 0, 0, 0, 0]);

  function jpeg(b) {
    const out = [b.subarray(0, 2)], found = new Set(); let o = 2, exif = null, removed = 0, hold = [];
    while (o + 4 <= b.length) {
      if (b[o] !== 0xff) throw new Error('not a readable JPEG');
      const m = b[o + 1];
      if (m === 0xff) { o++; continue; }                       // padding
      if (m === 0xda) break;                                    // start of the picture data
      const len = (b[o + 2] << 8) | b[o + 3], seg = b.subarray(o, o + 2 + len), id = str(b, o + 4, Math.min(12, len));
      let keep = true;
      if (m === 0xe0 && !id.startsWith('JFIF')) { keep = false; found.add('an embedded preview picture'); }
      else if (m === 0xe1) { keep = false; if (id.startsWith('Exif')) { exif = readExif(b.subarray(o + 10, o + 2 + len)); found.add('camera and capture details'); } else found.add('editing history'); }
      else if (m === 0xed) { keep = false; found.add('caption and keyword data'); }
      else if (m === 0xfe) { keep = false; found.add('a text comment'); }
      else if (m === 0xe2) { keep = id.startsWith('ICC_PROFILE'); if (!keep) found.add('extra embedded images'); }
      else if (m >= 0xe3 && m <= 0xef && m !== 0xee) { keep = false; found.add('app-specific data'); }
      if (keep) hold.push(seg); else removed += seg.length;
      o += 2 + len;
    }
    if (o + 4 > b.length) throw new Error('not a readable JPEG');
    // walk the picture data to its true end, so anything stuck on afterwards (a second image, a video clip) is dropped
    let p = o;
    for (;;) {
      if (p + 1 >= b.length) { p = b.length; break; }
      if (b[p] !== 0xff) { p++; continue; }
      const m = b[p + 1];
      if (m === 0x00 || m === 0xff || (m >= 0xd0 && m <= 0xd7)) { p += m === 0xff ? 1 : 2; continue; }
      if (m === 0xd9) { p += 2; break; }
      p += 2 + ((b[p + 2] << 8) | b[p + 3]);                    // another table or scan header
    }
    if (p < b.length) { removed += b.length - p; found.add('data attached after the picture (' + Math.round((b.length - p) / 1024) + ' KB)'); }
    if (exif) { if (exif.gps) found.add('location'); if (exif.camera) found.add('camera model (' + exif.camera + ')'); if (exif.date) found.add('date and time taken'); }
    if (exif && exif.orientation >= 2 && exif.orientation <= 8) { const seg = orientationSegment(exif.orientation); out.push(seg); removed -= seg.length; }
    out.push(...hold, b.subarray(o, p));
    return { out: cat(out), found: [...found], removed, keptRotation: !!(exif && exif.orientation >= 2 && exif.orientation <= 8) };
  }
  // the picture itself, its colours and transparency, and animation frames; nothing descriptive
  const PNG_KEEP = new Set(['IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'cICP', 'sBIT', 'bKGD', 'pHYs', 'acTL', 'fcTL', 'fdAT']);
  const WEBP_KEEP = new Set(['VP8 ', 'VP8L', 'VP8X', 'ALPH', 'ANIM', 'ANMF', 'ICCP']);
  function png(b) {
    const out = [b.subarray(0, 8)], found = new Set(); let o = 8, removed = 0, ended = false;
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    while (o + 12 <= b.length) {
      const len = dv.getUint32(o), type = str(b, o + 4, 4), end = o + 12 + len;
      if (end > b.length) throw new Error('not a readable PNG');
      if (['tEXt', 'zTXt', 'iTXt'].includes(type)) { found.add('text notes (such as software, author or description)'); removed += end - o; }
      else if (type === 'eXIf') { found.add('camera and capture details'); const e = readExif(b.subarray(o + 8, o + 8 + len)); if (e.gps) found.add('location'); removed += end - o; }
      else if (type === 'tIME') { found.add('date last changed'); removed += end - o; }
      else if (PNG_KEEP.has(type)) out.push(b.subarray(o, end));
      else { found.add(type === 'caBX' ? 'content credentials (who made or edited it)' : 'other embedded data'); removed += end - o; }
      o = end;
      if (type === 'IEND') { ended = true; break; }
    }
    if (!ended) throw new Error('not a readable PNG');
    if (o < b.length) { removed += b.length - o; found.add('data attached after the picture (' + Math.round((b.length - o) / 1024) + ' KB)'); }
    return { out: cat(out), found: [...found], removed, keptRotation: false };
  }
  function webp(b) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), chunks = [], found = new Set(); let o = 12, removed = 0;
    const end = Math.min(b.length, 8 + dv.getUint32(4, true));
    while (o + 8 <= end) {
      const id = str(b, o, 4), len = dv.getUint32(o + 4, true), next = o + 8 + len + (len & 1);
      if (o + 8 + len > b.length) throw new Error('not a readable WebP');
      if (id === 'EXIF') { found.add('camera and capture details'); const off = str(b, o + 8, 4) === 'Exif' ? 6 : 0; if (readExif(b.subarray(o + 8 + off, o + 8 + len)).gps) found.add('location'); removed += next - o; }
      else if (id === 'XMP ') { found.add('editing history'); removed += next - o; }
      else if (!WEBP_KEEP.has(id)) { found.add(id === 'C2PA' ? 'content credentials (who made or edited it)' : 'other embedded data'); removed += next - o; }
      else {
        let c = b.subarray(o, Math.min(next, b.length));
        if (id === 'VP8X') { c = c.slice(); c[8] &= ~0x0c; }    // clear the "has EXIF" and "has XMP" flags
        chunks.push(c);
      }
      o = next;
    }
    if (end < b.length) { removed += b.length - end; found.add('data attached after the picture'); }
    const body = cat(chunks), head = new Uint8Array(12); head.set(b.subarray(0, 12)); new DataView(head.buffer).setUint32(4, 4 + body.length, true);
    return { out: cat([head, body]), found: [...found], removed, keptRotation: false };
  }
  // Returns { type, out, found: [descriptions], removed: bytes, keptRotation } or null when the format is not one handled here.
  function strip(bytes) {
    const t = kind(bytes); if (!t) return null;
    const r = t === 'jpeg' ? jpeg(bytes) : t === 'png' ? png(bytes) : webp(bytes);
    return { type: t, ...r };
  }
  return { strip, kind };
})();
if (typeof module !== 'undefined') module.exports = ImgClean;
