// Small self-contained tools for the Tools tab. Nothing here touches vault keys or storage.
const Tools = (() => {
  const C = globalThis.crypto, subtle = C.subtle;
  // an integer in [0, max) with every value equally likely (plain "random % max" would favour small values)
  function pick(max) {
    const lim = Math.floor(0x100000000 / max) * max, b = new Uint32Array(1);
    for (;;) { C.getRandomValues(b); if (b[0] < lim) return b[0] % max; }
  }
  // random words from a list; bits = how many yes/no guesses an attacker who knows the method still faces
  function passphrase(list, n, o = {}) {
    const sep = o.sep === undefined ? ' ' : o.sep, words = [];
    for (let i = 0; i < n; i++) { const w = list[pick(list.length)]; words.push(o.capital ? w[0].toUpperCase() + w.slice(1) : w); }
    let bits = n * Math.log2(list.length);
    if (o.digit) { words.push(String(pick(100)).padStart(2, '0')); bits += Math.log2(100); }
    return { text: words.join(sep), bits };
  }
  const verdict = bits => bits < 50 ? 'Too easy to guess for anything important.' : bits < 64 ? 'Reasonable for a vault, where Argon2id slows guessing. Too short for a zip.'
    : bits < 90 ? 'Strong. Good for vaults, encrypted files and zips.' : 'Very strong, beyond any realistic guessing.';
  const normHex = s => String(s || '').toLowerCase().replace(/^sha-?256[:=\s]*/i, '').replace(/[^0-9a-f]/g, '');
  return { pick, passphrase, verdict, normHex };
})();
if (typeof module !== 'undefined') module.exports = Tools;
