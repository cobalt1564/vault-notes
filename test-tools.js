// Secret splitting: field arithmetic, every combination of pieces, and each way it can go wrong.
const Tools = require('./tools.js'), assert = require('assert');
const fails = async (p, re, label) => { let msg = null; try { await p; } catch (e) { msg = e.message; } assert(msg !== null, label + ' should fail'); assert(re.test(msg), label + ': "' + msg + '"'); };
const combos = (arr, k) => k === 0 ? [[]] : arr.flatMap((v, i) => combos(arr.slice(i + 1), k - 1).map(c => [v, ...c]));
(async () => {
  const { mul, div } = Tools._gf;
  for (let a = 1; a < 256; a++) { assert.strictEqual(mul(a, div(1, a)), 1); assert.strictEqual(div(mul(a, 87), 87), a); }
  assert.strictEqual(mul(0x57, 0x83), 0xc1, 'matches the published AES field example');
  const secret = 'Vault "Legacy" Secret Key: V1-ABCDE-FGHJK-MNPQR-STVWX-YZ012-3 ✓ café';
  for (const [n, k] of [[2, 2], [3, 2], [5, 3], [8, 5], [16, 16]]) {
    const pieces = await Tools.splitSecret(secret, n, k);
    assert.strictEqual(pieces.length, n); assert(pieces.every(p => /^VNS2\.[0-9A-F]{6}\.\d+\.\d+\.\d+\.\d+\.[0-9A-Z-]+\.[0-9A-F]{4}$/.test(p)));
    assert(pieces.every(p => !p.includes('ABCDE') && !p.toLowerCase().includes('legacy')));
    const subsets = combos(pieces, k).slice(0, 60);
    for (const sub of subsets) assert.strictEqual(await Tools.joinShares(sub.reverse().join('\n\n')), secret);
    assert.strictEqual(await Tools.joinShares(pieces.join(' ')), secret, 'extra pieces are fine');
    if (k > 2) await fails(Tools.joinShares(pieces.slice(0, k - 1).join('\n')), /needs \d+ different pieces/, 'too few');
  }
  const p3 = await Tools.splitSecret(secret, 3, 2), q3 = await Tools.splitSecret(secret, 3, 2);
  await fails(Tools.joinShares(p3[0]), /needs 2 different pieces and only 1 was given/, 'one piece');
  await fails(Tools.joinShares(p3[0] + '\n' + p3[0]), /only 1 was given/, 'same piece twice');
  await fails(Tools.joinShares(p3[0] + '\n' + q3[1]), /different secrets/, 'pieces from two sets');
  const typo = p3[1].replace(/\.([0-9A-Z])([0-9A-Z-]+)\.([0-9A-F]{4})$/, (m, a, b, c) => '.' + (a === 'A' ? 'B' : 'A') + b + '.' + c);
  await fails(Tools.joinShares(p3[0] + '\n' + typo), /Piece 2 has a typo/, 'typo');
  await fails(Tools.joinShares('hello'), /No pieces found/, 'nothing');
  await fails(Tools.joinShares(p3[0].slice(0, 30)), /incomplete|typo/, 'cut short');
  // forged piece with a recomputed check value still fails the final integrity check
  const crypto = require('crypto'); const f = p3[1].split('.'); const d = f[6].replace(/-/g, ''); f[6] = (d[0] === 'A' ? 'B' : 'A') + d.slice(1);
  f[7] = crypto.createHash('sha256').update(f.slice(0, 7).join('.')).digest('hex').slice(0, 4).toUpperCase();
  await fails(Tools.joinShares(p3[0] + '\n' + f.join('.')), /did not fit together/, 'forged piece');
  // tolerant of how people copy things: lower case, spaces, line breaks inside a piece, look-alike letters
  const messy = p3[0].toLowerCase().replace(/-/g, ' ').replace(/\./g, '.\n') + '\r\n\r\n> ' + p3[2].replace(/0/g, 'O');
  assert.strictEqual(await Tools.joinShares(messy), secret);
  // a single piece of a 2-piece secret is statistically unrelated to the secret: over many splits each byte position is uniform
  const one = 'A'; const seen = new Set(); for (let i = 0; i < 400; i++) seen.add((await Tools.splitSecret(one, 2, 2))[0].split('.')[6]); assert(seen.size > 150, 'piece contents vary: ' + seen.size);
  await fails(Tools.splitSecret('', 3, 2), /nothing to split/, 'empty'); await fails(Tools.splitSecret('x', 3, 1), /at least 2/, 'k=1'); await fails(Tools.splitSecret('x'.repeat(5000), 3, 2), /too long/, 'long');
  // pieces do not give away how long the secret is, and pieces made by earlier versions still rejoin
  {
    const short = await Tools.splitSecret('abc', 3, 2), longer = await Tools.splitSecret('a'.repeat(31), 3, 2), next = await Tools.splitSecret('a'.repeat(32), 3, 2);
    assert.strictEqual(short[0].length, longer[0].length); assert.strictEqual(short[0].split('.')[5], longer[0].split('.')[5]); assert(next[0].length > longer[0].length);
    assert.strictEqual(await Tools.joinShares(short.slice(1).join(' ')), 'abc'); assert.strictEqual(await Tools.joinShares(next[0] + next[2]), 'a'.repeat(32));
    for (const t of ['x\u0080y', 'ends with nul\u0000', '\u2713'.repeat(40)]) { const ps = await Tools.splitSecret(t, 4, 3); assert.strictEqual(await Tools.joinShares(ps.slice(1).join('\n')), t); }
    assert.strictEqual(await Tools.joinShares(["VNS1.82A9FD.2.3.1.25.1C8E1-R0KDT-24AB7-7J320-EJ647-CBW5G-N64SM-ZDRGH.FF73","VNS1.82A9FD.2.3.2.25.MYA7F-EWCDP-2KVYT-9BC3A-2D85V-6SFZ8-Q8W9M-HDBDQ.8243"].join('\n')), 'old format secret \u2713');
    let mixed = null; try { await Tools.joinShares(["VNS1.82A9FD.2.3.1.25.1C8E1-R0KDT-24AB7-7J320-EJ647-CBW5G-N64SM-ZDRGH.FF73","VNS1.82A9FD.2.3.2.25.MYA7F-EWCDP-2KVYT-9BC3A-2D85V-6SFZ8-Q8W9M-HDBDQ.8243"][0] + ' ' + short[0]); } catch (e) { mixed = e.message; } assert(/different secrets/.test(mixed), mixed);
  }
  // ---- two-factor codes: the published RFC 6238 test values ----
  {
    const b32 = buf => { let bits = '', out = ''; for (const b of buf) bits += b.toString(2).padStart(8, '0'); for (let i = 0; i < bits.length; i += 5) out += 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)]; return out; };
    const seed = n => b32(Buffer.from('1234567890'.repeat(7).slice(0, n)));
    const link = (alg, n) => 'otpauth://totp/Example:alice@example.com?secret=' + seed(n) + '&issuer=Example&digits=8&algorithm=' + alg;
    const rfc = [[59, '94287082', '46119246', '90693936'], [1111111109, '07081804', '68084774', '25091201'], [1111111111, '14050471', '67062674', '99943326'], [1234567890, '89005924', '91819424', '93441116'], [2000000000, '69279037', '90698825', '38618901'], [20000000000, '65353130', '77737706', '47863826']];
    for (const [t, a, b, c] of rfc) {
      assert.strictEqual((await Tools.totp(link('SHA1', 20), t * 1000)).code, a); assert.strictEqual((await Tools.totp(link('SHA256', 32), t * 1000)).code, b); assert.strictEqual((await Tools.totp(link('SHA512', 64), t * 1000)).code, c);
    }
    // the everyday form: a bare setup key, six digits, thirty seconds
    const six = await Tools.totp('gezd gnbv-gy3t qojq GEZD GNBV GY3T QOJQ', 59000); assert.strictEqual(six.code, '287082'); assert.strictEqual(six.left, 1);
    assert.strictEqual((await Tools.totp(seed(20), 60000)).left, 30); assert.notStrictEqual((await Tools.totp(seed(20), 60000)).code, six.code);
    const p = Tools.parseOtp(link('SHA1', 20)); assert.strictEqual(p.label, 'Example:alice@example.com'); assert.strictEqual(p.digits, 8);
    assert.strictEqual(Tools.parseOtp('otpauth://totp/bob?secret=' + seed(20) + '&issuer=Acme&period=60').label, 'Acme: bob');
    for (const [bad, re] of [['', /Enter the setup key/], ['abc 189', /not valid/], ['otpauth://hotp/x?secret=' + seed(20), /time-based/], ['otpauth://totp/x?secret=' + seed(20) + '&digits=12', /settings/], ['otpauth://totp/x?secret=' + seed(20) + '&algorithm=MD5', /does not support/], ['A', /too short/]])
      assert.throws(() => Tools.parseOtp(bad), re, bad);
  }
  console.log('ALL TOOLS-MATH TESTS PASSED');
})().catch(e => { console.error('FAIL', e); process.exit(1); });
