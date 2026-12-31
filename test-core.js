const VN = require('./core.js');
const assert = require('assert');
const enc = new TextEncoder();
const fails = async (p, label) => { let ok = false; try { await p; } catch (e) { ok = true; } assert(ok, label + ' should fail'); };

(async () => {
  // Secret Key encoding
  for (let i = 0; i < 200; i++) {
    const b = VN.rand(16), s = VN.skEncode(b);
    assert(/^V1-[0-9A-Z]{5}(-[0-9A-Z]{5}){4}-[0-9A-Z]$/.test(s), s);
    assert.deepStrictEqual([...VN.skDecode(s)], [...b]);
    assert.deepStrictEqual([...VN.skDecode(s.toLowerCase().replace(/-/g, ' '))], [...b]);
  }
  assert.throws(() => VN.skDecode('V1-123'));

  // a chosen Secret Key needs Argon2id, and says so where it is missing
  await fails(VN.createVault('X', 'p', { skText: 'my own key' }), 'a chosen key without Argon2');

  // without Argon2 supplied, new vaults fall back to PBKDF2 and Argon2 vaults refuse to open
  const t0 = Date.now();
  const { vault, session } = await VN.createVault('Personal', 'correct horse battery staple');
  console.log('create (PBKDF2, 1M iterations):', Date.now() - t0, 'ms');
  assert.strictEqual(vault.header.kdf.alg, VN.PBKDF); assert.strictEqual(vault.header.kdf.iter, 1000000);
  await fails(VN.upgradeKdf(vault, session, 'correct horse battery staple'), 'upgrade without Argon2');

  // Argon2id: the bundled library must match an independent implementation (Python cryptography / OpenSSL)
  const hw = require('./vendor/hash-wasm-4.12.0-argon2.umd.min.js');
  const argon = ({ password, salt, m, t, p }) => hw.argon2id({ password, salt, parallelism: p, iterations: t, memorySize: m, hashLength: 32, outputType: 'binary' });
  const ref = Buffer.from(await argon({ password: enc.encode('correct horse battery staple'), salt: Uint8Array.from({ length: 16 }, (_, i) => i), m: 65536, t: 3, p: 1 })).toString('hex');
  assert.strictEqual(ref, '0d1a3c6523c8f06e4e0af9c515aa5b5448cfebd6838f2d52c3d8b6ef8ddc3c2e', 'Argon2id output differs from the reference');
  VN.setArgon2(argon);
  {
    // Secret Keys the user chose: turned into a standard key by Argon2id with a salt tied to the vault; either form opens it
    const own = 'Grandad\u2019s red Shed 47', p = 'x', { vault: v } = await VN.createVault('Own', p, { skText: '  ' + own + ' ' });
    assert.strictEqual(v.sk, own, 'kept exactly as typed'); await VN.openVault(v, p, own); const r0 = await VN.skResolve(own, v.id), std = VN.skEncode(r0.bytes); assert.strictEqual(r0.text, own);
    await VN.openVault({ ...v, sk: std }, p, std);      // vaults from 0.25.0 hold the V1 form of a chosen key; it still opens them
    { const s0 = await VN.openVault(v, p, own), h2 = await VN.changePassphrase(v, s0, 'new one'); await VN.openVault({ ...v, header: h2 }, 'new one', own); const h3 = await VN.upgradeKdf(v, s0, p); await VN.openVault({ ...v, header: h3 }, p, own); }
    await fails(VN.openVault(v, p, own.toLowerCase()), 'capitals count'); await fails(VN.openVault(v, 'y', own), 'wrong password'); await fails(VN.openVault(v, p, ''), 'no key');
    const salt = require('crypto').createHash('sha256').update('vaultnotes/v1/chosen-sk/' + v.id).digest().subarray(0, 16);
    const want = Buffer.from(await argon({ password: enc.encode(own.normalize('NFKC')), salt, m: 65536, t: 3, p: 1 })).subarray(0, 16);
    assert(want.equals(Buffer.from(r0.bytes)), 'matches an independent calculation');
    assert.notStrictEqual(VN.skEncode((await VN.skResolve(own, 'another-vault')).bytes), std, 'the same words give a different key in another vault');
    const s = await VN.openVault(v, p, own), nk = await VN.changeSecretKey(v, s, p, 'second choice'); assert.strictEqual(nk.sk, 'second choice'); await VN.openVault({ ...v, header: nk.header }, p, 'second choice'); await fails(VN.openVault({ ...v, header: nk.header }, p, own), 'the old key after a change');
    const gen = VN.skEncode(VN.rand(16)); assert.strictEqual(VN.skEncode((await VN.changeSecretKey(v, s, p, gen), VN.skDecode((await VN.changeSecretKey(v, s, p, gen)).sk))), gen, 'a pasted generated key is used as it is');
    await fails(VN.changeSecretKey(v, s, p, 'V1-oops'), 'a mistyped generated key is not taken as a chosen one');
    let shape = 0; for (let i = 0; i < 40; i++) { const t = 'mypasswordisverylong2026' + 'abcdefgh'[i % 8] + 'jkmnp'[i % 5]; const r = await VN.skResolve(t, v.id); if (!r.custom) { shape++; await fails(VN.changeSecretKey(v, s, p, t), 'text shaped like a generated key'); break; } }
    assert(shape, 'the look-alike case was exercised');
  }
  const t1 = Date.now();
  const av = await VN.createVault('Argon', 'correct horse battery staple');
  console.log('create (Argon2id, 64 MiB x3):', Date.now() - t1, 'ms');
  assert.deepStrictEqual({ ...av.vault.header.kdf, salt: 0 }, { alg: VN.ARGON, m: 65536, t: 3, p: 1, salt: 0 });
  const arec = { id: 'a', type: 'note', ...(await VN.sealJSON(av.session, 'a', 'note', { x: 1 })) };
  assert.deepStrictEqual(await VN.openJSON(await VN.openVault(av.vault, 'correct horse battery staple', av.vault.sk), arec), { x: 1 });
  await fails(VN.openVault(av.vault, 'wrong', av.vault.sk), 'Argon2 wrong passphrase');
  await fails(VN.openVault(av.vault, 'correct horse battery staple', VN.skEncode(VN.rand(16))), 'Argon2 wrong Secret Key');
  // credentials changed on an Argon2 vault stay on Argon2; package round trip keeps the parameters
  const ah = await VN.changePassphrase(av.vault, av.session, 'new argon passphrase'); assert.strictEqual(ah.kdf.alg, VN.ARGON);
  const [ap] = VN.readPackage(VN.makePackage([VN.packVault(av.vault, [arec])]));
  assert.deepStrictEqual({ ...ap.vault.header.kdf, salt: 0 }, { alg: VN.ARGON, m: 65536, t: 3, p: 1, salt: 0 });
  assert.deepStrictEqual(await VN.openJSON(await VN.openVault(ap.vault, 'correct horse battery staple', av.vault.sk), ap.items[0]), { x: 1 });
  // upgrading a PBKDF2 vault in place keeps the data and both credentials
  const up = { ...vault, header: await VN.upgradeKdf(vault, session, 'correct horse battery staple') };
  assert.strictEqual(up.header.kdf.alg, VN.ARGON);
  const us = await VN.openVault(up, 'correct horse battery staple', vault.sk);
  assert.deepStrictEqual([...us.mk], [...session.mk], 'same master key after upgrade');

  // item round trip
  const note = { title: 'Héllo ✓', body: 'secret body', tags: ['a'] };
  const rec = { id: VN.uuid(), vaultId: vault.id, type: 'note', ref: '', ...(await VN.sealJSON(session, 'x', 'note', note)) };
  rec.id = 'x';
  assert.deepStrictEqual(await VN.openJSON(session, rec), note);
  const raw = Buffer.from(rec.ct).toString('latin1');
  assert(!raw.includes('secret body'), 'plaintext must not appear in ciphertext');

  // reopen with passphrase + Secret Key
  const s2 = await VN.openVault(vault, 'correct horse battery staple', vault.sk);
  assert.deepStrictEqual(await VN.openJSON(s2, rec), note);
  await fails(VN.openVault(vault, 'wrong passphrase', vault.sk), 'wrong passphrase');
  await fails(VN.openVault(vault, 'correct horse battery staple', VN.skEncode(VN.rand(16))), 'wrong Secret Key');
  // NFKC normalisation: composed vs decomposed
  const v3 = await VN.createVault('n', 'café pass', { iter: 1000 });
  await VN.openVault(v3.vault, 'café pass', v3.vault.sk);

  // tampering and mislabelling are detected
  const bad = { ...rec, ct: rec.ct.slice() }; bad.ct[5] ^= 1;
  await fails(VN.openJSON(session, bad), 'tampered ciphertext');
  await fails(VN.openJSON(session, { ...rec, id: 'y' }), 'moved to another id');
  await fails(VN.openJSON(session, { ...rec, type: 'ver' }), 'changed type');
  const other = await VN.createVault('Other', 'another passphrase', { iter: 1000 });
  await fails(VN.openJSON(other.session, rec), 'other vault key');

  // binary attachment round trip (3 MB)
  const big = new Uint8Array(3 * 1024 * 1024); for (let i = 0; i < big.length; i++) big[i] = (i * 31) & 255;
  const brec = { id: 'b1', type: 'blob', ...(await VN.sealItem(session, 'b1', 'blob', big)) };
  assert(Buffer.from(await VN.openItem(session, brec)).equals(Buffer.from(big)));

  // change passphrase keeps data readable, old passphrase stops working
  const newHeader = await VN.changePassphrase(vault, session, 'a brand new passphrase');
  const vault2 = { ...vault, header: newHeader };
  const s3 = await VN.openVault(vault2, 'a brand new passphrase', vault.sk);
  assert.deepStrictEqual(await VN.openJSON(s3, rec), note);
  await fails(VN.openVault(vault2, 'correct horse battery staple', vault.sk), 'old passphrase');

  // change Secret Key: new key opens, old key stops working, data still readable
  const ck = await VN.changeSecretKey(vault2, s3, 'a brand new passphrase');
  assert.notStrictEqual(ck.sk, vault.sk);
  const vault4 = { ...vault2, header: ck.header, sk: ck.sk };
  const s6 = await VN.openVault(vault4, 'a brand new passphrase', ck.sk);
  assert.deepStrictEqual(await VN.openJSON(s6, rec), note);
  await fails(VN.openVault(vault4, 'a brand new passphrase', vault.sk), 'old Secret Key');
  // hint travels in the package
  const [hp] = VN.readPackage(VN.makePackage([VN.packVault({ ...vault, hint: 'first pet + year' }, [])]));
  assert.strictEqual(hp.vault.hint, 'first pet + year');

  // PIN quick re-lock
  const w = await VN.pinWrap(session, '482913');
  const s4 = await VN.pinUnwrap(w, '482913');
  assert.deepStrictEqual(await VN.openJSON(s4, rec), note);
  await fails(VN.pinUnwrap(w, '000000'), 'wrong PIN');

  // biometric wraps (PRF output simulated with random bytes)
  const prf = VN.rand(32), prf2 = VN.rand(32);
  const b1 = await VN.bioWrapMK(session, prf);
  assert.strictEqual(b1.mode, 'bio');
  assert.deepStrictEqual(await VN.openJSON(await VN.bioUnwrapMK(vault.id, b1, prf), rec), note);
  await fails(VN.bioUnwrapMK(vault.id, b1, prf2), 'different authenticator');
  await fails(VN.bioUnwrapMK(other.vault.id, b1, prf), 'wrap moved to another vault');
  const b2 = await VN.bioWrapMK(session, prf, '246810');
  assert.strictEqual(b2.mode, 'bio+pin');
  assert.deepStrictEqual(await VN.openJSON(await VN.bioUnwrapMK(vault.id, b2, prf, '246810'), rec), note);
  await fails(VN.bioUnwrapMK(vault.id, b2, prf, '000000'), 'right biometric, wrong PIN');
  await fails(VN.bioUnwrapMK(vault.id, b2, prf2, '246810'), 'right PIN, wrong biometric');
  await fails(VN.bioUnwrapMK(vault.id, { ...b2, mode: 'bio' }, prf), 'PIN mode downgraded to biometric only');
  const skBox = await VN.bioWrapSK(vault.id, prf, vault.sk);
  assert.strictEqual(await VN.bioUnwrapSK(vault.id, skBox, prf), vault.sk);
  await fails(VN.bioUnwrapSK(vault.id, skBox, prf2), 'Secret Key with wrong biometric');
  assert(!Buffer.from(skBox.ct).toString('latin1').includes(vault.sk));

  // package round trip; package has no Secret Key and no plaintext
  const pkg = VN.makePackage([VN.packVault(vault, [rec, brec])]);
  assert(!pkg.includes(vault.sk) && !pkg.includes(vault.sk.replace(/-/g, '')), 'package must not contain Secret Key');
  assert(!pkg.includes('secret body') && !pkg.includes('"sk"') && !pkg.includes('settings'));
  const [imp] = VN.readPackage(pkg);
  assert.strictEqual(imp.vault.sk, undefined);
  const s5 = await VN.openVault(imp.vault, 'correct horse battery staple', vault.sk);
  assert.deepStrictEqual(await VN.openJSON(s5, imp.items[0]), note);
  assert(Buffer.from(await VN.openItem(s5, imp.items[1])).equals(Buffer.from(big)));
  assert.throws(() => VN.readPackage('{"format":"x"}'));
  assert.throws(() => VN.readPackage('not json'));

  // recovery code
  { const code = await VN.recMake(); assert(/^R1(-[0-9A-HJKMNP-TV-Z]{5}){6}$/.test(code), code); assert.notStrictEqual(code, await VN.recMake());
    const v = { ...vault, rec: await VN.recSet(session, code, 5, 'dev') }; assert(await VN.recVerify(session, v.rec));
    for (const t of [code, code.toLowerCase().replace(/-/g, ' '), code.slice(3), 'Vault Notes vault "X"\nRecovery code: ' + code + '\n', 'VAULT NOTES RECOVERY CODE\nMade: today\nRecovery code:  ' + code + '\n\nWHAT THIS IS', code.slice(3).replace(/0/g, 'O').replace(/1/g, 'l')]) assert(Buffer.from((await VN.recOpen(v, t)).mk).equals(Buffer.from(session.mk)), t);
    const bad = async (t, re) => { let m = ''; try { await VN.recOpen(v, t); } catch (e) { m = e.message; } assert(re.test(m), t + ' -> ' + m); };
    const typo = code.slice(0, 5) + (code[5] === 'A' ? 'B' : 'A') + code.slice(6); await bad(typo, /typing mistake/); await bad(await VN.recMake(), /not the recovery code/); await bad('', /30 letters/); await bad(code.slice(0, -1), /30 letters/);
    const [p] = VN.readPackage(VN.makePackage([VN.packVault(v, [])])); assert(Buffer.from((await VN.recOpen(p.vault, code)).mk).equals(Buffer.from(session.mk)), 'survives a package');
    assert(!(await VN.recVerify(session, { ...v.rec, mt: 6 }))); const off = await VN.recSet(session, null, 7, 'dev'); assert(await VN.recVerify(session, off)); await assert.rejects(VN.recOpen({ ...v, rec: off }, code), /no recovery code/); }

  VN.closeSession(session);
  assert(session.mk.every(b => b === 0), 'master key wiped on lock');
  console.log('ALL CORE TESTS PASSED');
})().catch(e => { console.error('FAIL', e); process.exit(1); });
