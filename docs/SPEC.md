# Vault Notes: design spec

Encrypted notes app. One self-contained HTML file that runs in a modern browser. No server and no account. Nothing leaves the device unless sync is switched on, and then only as ciphertext.

Current version: **0.37.0** (see `CHANGELOG.md`). File format: **v1**. Package format: **2**. Files archive format: **1**.

The app has four tabs: **Notes** (vaults), **Files** (encrypt, zip, open), **Send** (move files and text between devices), **Tools** (small utilities).

Live app: https://cobalt1564.github.io/vault-notes/ · Source: https://github.com/cobalt1564/vault-notes

## Decisions

| Topic | Decision |
|---|---|
| Platform | Single HTML page hosted on GitHub Pages (needed for iPhone and biometrics); also usable as a local file on desktop. |
| Chrome extension | Built in 0.7.0, removed in 0.7.1. Installing needed developer mode or a store listing with a review per update; judged not worth the upkeep. |
| Storage | Browser IndexedDB on each device, treated as a working copy. Durable copies are Dropbox sync, the automatic backup file on desktop, and exported packages. |
| Vaults | Each vault is self-contained: own passphrase, own Secret Key, own data, opened independently. |
| Legacy | A separate Legacy vault with its own Secret Key, so its recovery sheet opens nothing else. |
| Secret Key | 128 random bits generated on the device by default, or text the user chooses. Combined with the passphrase. Remembered per device after first entry. |
| Passphrase | Spaces allowed and significant. Unicode normalised (NFKC). No minimum strength: weak choices are allowed after one warning (since 0.25.0). |
| Key derivation | Argon2id (64 MiB, 3 passes) for new vaults; PBKDF2 vaults upgrade in place. |
| Hint | Optional per vault, stored unencrypted, shown on the unlock screen. |
| Unlock options | Passphrase; biometrics; biometrics + PIN; biometrics + passphrase. Per vault, per device. |
| Recovery | Version history, 30-day trash, backup packages, automatic backup file. A vault can have an optional recovery code (off by default) that replaces a lost passphrase or Secret Key; without one, no reset exists. |
| Sync | Optional per vault: Dropbox, device-to-device, or both. Off by default. |
| Dropbox app key | Not kept in the repository. Entered once per device; printed on the recovery sheet; carried in packages. |
| Credential changes | Passphrase and Secret Key can be changed while unlocked, behind warnings and confirmation. |
| Files tab | Lives in the same page as Notes, as a separate module that never touches vault keys or storage. Passphrase only, no Secret Key, because archives are opened elsewhere. Stores nothing. |
| Self-extracting files | Not built. A Windows `.exe` is impractical, and a self-decrypting HTML file is blocked or distrusted by email systems; both ends can open the app's address instead. |
| Hosting | Nothing else should be published under `cobalt1564.github.io`: browsers share a site's storage across every page at that address. |
| Re-keying | Changing the passphrase or Secret Key re-wraps the same master key. "Re-key" instead builds a new vault (new id, master key, Secret Key, passphrase), copies every item across under new ids and re-encrypts it; the old vault is renamed and left for the user to delete. |
| Secret Key on device | Kept in browser storage by default so only the passphrase is typed. Per device it can be withheld ("ask every time"), or locked behind biometrics in the Biometrics + passphrase mode. |
| Versioning | Every change gets a version number, a changelog entry and its own commit. Releases to the live app wait for a confirmed backup when stored data changes shape. |

## Where it runs

| How it is opened | Notes and encryption | Biometrics | Dropbox sync | Device-to-device | Automatic backup file |
|---|---|---|---|---|---|
| GitHub Pages address, desktop Chrome or Edge | Yes | Yes | Yes | Yes | Yes |
| GitHub Pages address, iPhone, Safari, Firefox | Yes | Yes | Yes | Yes | No |
| Local file, desktop browser | Yes | No | Should work, untested | Should work, untested | Chrome and Edge, untested |
| Local file, iPhone | Only in a browser that opens local HTML (Edge reported to) | No | Untested | Untested | No |
| Claude preview page | Trial only; storage not durable | No | No | No | No |

## Encryption (format v1)

AES, HKDF, HMAC and PBKDF2 come from the browser's Web Crypto. Argon2id comes from hash-wasm 4.12.0 (MIT), bundled.

1. `stretched` (32 bytes) from the passphrase and a 16-byte salt: Argon2id (65,536 KiB, 3 passes, 1 lane), or PBKDF2-HMAC-SHA-512 with 1,000,000 rounds for older vaults.
2. `KEK = HKDF-SHA-512(stretched ‖ SecretKey, salt, "vaultnotes/v1/kek/<vaultId>")` → AES-256-GCM key
3. `MK` = 32 random bytes (master key), stored encrypted under KEK
4. From MK by HKDF: `wrapKey` ("…/wrap/…", AES-256-GCM) and `macKey` ("…/sync/…", HMAC-SHA-256)
5. Every item gets a fresh random 256-bit key, wrapped by `wrapKey`, and is encrypted with AES-256-GCM. Vault id, item id and item type are bound in as authenticated data.

Changing the passphrase, Secret Key or derivation method re-encrypts only the master key.

**Chosen Secret Key.** Shown and printed as typed (outer spaces trimmed). The device's readable storage holds only the derived 128-bit code; the typed words are kept beside it encrypted under `wrapKey`, so they can be shown again only while the vault is open. To derive key material the text is NFKC-normalised and put through Argon2id (64 MiB, 3 passes) with salt = first 16 bytes of SHA-256("vaultnotes/v1/chosen-sk/" + vault id). The first 16 bytes of the result take the place of the 128 random bits, so the vault format is unchanged. The stretching matters because the Secret Key otherwise enters only at the fast HKDF step. Text starting with `V1` is always read as a generated key.

**Recovery code.** Optional. `R1-` and 30 Crockford base32 characters: 28 random (140 bits) and 2 that catch typing mistakes. `HKDF-SHA-512(code, 32-byte salt, "vaultnotes/v1/recovery/<vaultId>")` wraps MK with AES-256-GCM. The result (`rec`) sits beside the header in the vault record, sync data and packages, with its own HMAC-signed stamp; the newer stamp wins, and turning it off is a stamped empty record. Storage services can see whether a vault has one. Re-keying drops it.

**Quantum resistance.** Vaults, packages, sync data and passphrase archives use only symmetric cryptography and hashing, for which no practical quantum attack is known. Personal keys and the device-to-device link combine classical key agreement with ML-KEM-768 (FIPS 203) since 0.35.0, so both have to be broken. Signatures (P-256) are not resistant. Neither are things encrypted for a person whose older public key is still in use, nor a link to a device on an older version.

**Biometric unlock** uses a passkey with the WebAuthn PRF extension. Biometrics: `HKDF(prf)` wraps MK. Biometrics + PIN: `HKDF(prf ‖ PBKDF2(PIN))` wraps MK. Biometrics + passphrase: `HKDF(prf)` wraps the Secret Key, which is removed from readable storage. The first two modes require the passphrase every 14 days. A passkey made on the device is named in the unlock request; a reused one (`bio.pick`) is requested without naming it, as at setup, and the returned id is checked against the stored one.

## Sync design

- **Change stamps.** Every item has `mt` (time of last change, never going backwards on a device), `dv` (device id) and `sig = HMAC(macKey, id | type | ref | mt | dv | SHA-256(ciphertext))`.
- **Time.** Stamps use the device's clock corrected by an outside time when one was heard in the last ten minutes: `now` in every relay reply, `server_modified` in every Dropbox upload reply, or `now` in a direct-sync greeting from a device that knows it. While the time is known, held items stamped more than 5 minutes ahead are re-stamped at the start of a sync, and an incoming one is accepted only where nothing changed locally (else a note goes to History), then re-stamped. Its future time never moves the local clock. The same ciphertext under two stamps is not a clash. While the time is not known, stamps are taken as they are.
- **Deletion markers.** A permanent delete replaces the item with a signed marker (`type: tomb`) holding no content.
- **Merge rule.** For each item the higher stamp wins. If both copies of a *note* changed since the two sides last agreed, the losing copy is decrypted and filed as a History version under an id derived from the note id and its stamp, so every device files it once.
- **Combining.** Each save records inside the encrypted note when each part last changed (`pt`: title, body, folder, fields, trashedAt, any other top-level key; and per item for tags and atts), with a fingerprint of the note so a save by a version that does not keep the records is noticed. Given two versions and the time both sides last agreed (the base stamp for that remote), a part changed on one side only is taken from that side. A part changed on both is taken from the later version; the other version goes to History and `clash {ver, parts, at, done}` asks the person to choose. With no usable records or no base, the merge rule above applies unchanged. Two devices combining the same pair write equal contents under different stamps, and the next sync settles on one.
- **Integrity.** Anything from a remote is accepted only if its signature verifies. A service can withhold updates but cannot forge a deletion, bump a stamp, swap contents or change the vault's name, hint or lock.
- **Vault details** (name, hint, lock header) sync the same way, with their own signed stamp.
- **Old items** are stamped on first unlock from their own contents (note's last-changed time, version's time), so every device derives the same stamp.

**Dropbox layout**, inside `Apps/<your app>/<vaultId>/`:
- `index.json`: every item's stamp and signature, plus vault details. Written with a version check so two devices cannot overwrite each other.
- `seg/*.json`: notes and versions in batches, one new file per sync that has changes; rewritten into fewer files when more than 30 build up.
- `blob/<id>`: one file per attachment.

Dropbox sees file sizes, counts, change times and the vault's name and hint. It cannot read contents. The sign-in token is stored on each device encrypted under `wrapKey`.

**Dropbox app registration:** Scoped access, App folder, permissions `files.metadata.read`, `files.content.read`, `files.content.write`. Sign-in is PKCE with the copy-code flow (no redirect address, no app secret).

**Device-to-device:** a WebRTC data channel with no relay servers configured. Pairing codes are the browser's connection description, compressed; they carry the key fingerprints that authenticate the channel. Each side sends its list of stamps, requests what it needs, and merges with the same engine.

**Extra layer on a direct link.** A pairing code carries `k:1` when the app supports it. If both do, the offering side sends a one-time ML-KEM-768 public key as the first message, and the other replies with a ciphertext. `HKDF-SHA-256(shared secret, salt = pairing check value, info = "vaultnotes link v2|offer or answer|" ‖ SHA-256(public key) ‖ SHA-256(ciphertext))` gives an AES-256-GCM key per direction, and each frame uses a 64-bit counter as its nonce. Anything unencrypted, altered, repeated or out of order ends the link. The pairing check value includes whether the layer is on, so removing `k` from a code is noticed like a swapped code.

**Pairing check.** Each side hashes the two DTLS certificate fingerprints from the local and remote connection descriptions (sorted, SHA-256) and shows four words from the EFF list (about 52 bits). A swapped pairing code gives each side a different pair of fingerprints, so the words differ.

**Meeting through Dropbox.** A `_devices` folder at the top of the app folder (skipped when looking for vaults) holds two kinds of small files. Presence: `p.<device id>.<name, base64url>.json`, rewritten every 40 seconds while the Send tab is open; a device counts as present if its file is under 100 seconds older than the reader's own. Notes: `m.<to>.<from>.offer|answer.json` holding `{code, vaultId, sig}`, where `code` is the usual connection description and `sig = HMAC(macKey, "meet" | vaultId | from | to | kind | code)`. The caller writes an offer and polls for the answer every 2 seconds for a minute; the callee, polling every 5 seconds, answers any fresh offer and deletes it. Notes older than two minutes are deleted. A valid signature (same vault open on both) marks the link verified, because the signed description carries the certificate fingerprint; otherwise the safety words are shown. Dropbox sees device names, when they were present, and the connection descriptions (which include local network addresses). After an unannounced drop, the device with the lower id redials as soon as it sees the other present again, up to five times; returning to the app triggers an immediate check. A deliberate disconnect sends a goodbye first.

**Meeting through the relay.** `relay/core.js` is the service; `relay/worker.js` runs it on Cloudflare Workers with notes in one SQLite-backed Durable Object (a single table of key, value and expiry, cleared of expired rows on every request), and `relay/api/box.js` runs it as a Vercel function over Upstash Redis (REST). A request may `get` up to 40 keys, `put` up to 12 values (8,000 characters, 10 to 600 seconds to live) and `del` up to 40 keys; keys are 40 to 64 hex characters. It checks the request's origin, throttles floods per address in memory, and sends only MGET, SET with expiry, and DEL. Clients derive everything from a 32-byte secret: box names are `HMAC-SHA-256(secret, "box|" + label)` and contents are AES-256-GCM under `HMAC(secret, "encrypt")`. For a short code (three EFF words of 3 to 5 letters, from 1,476, about 31 bits; four-word codes from older versions are still accepted) the secret is PBKDF2-SHA-256 of the words with 200,000 rounds; the offer sits in box `offer` for 5 minutes and the reply in `answer`. For remembered devices the secret is 32 random bytes sent over the first verified link by the device with the lower id; presence is box `here|<device id>` (rewritten every 40 seconds, expiring after 100), calls are `offer|<callee id>` and `answer|<caller id>`. Peers are kept in `localStorage` (`vn-peers`: id, name, secret), outside any vault, because the Send tab works without one; the secret only lets two devices find and authenticate each other for Send. A link made this way is marked verified (by the code, or by the shared secret). The relay address is injected at build time from `relay.config.json` and added to the page's `connect-src`.

**Vault sync between remembered devices.** While a vault is unlocked and this is not switched off (`settings.peerSync`), the app checks the relay every 10 seconds (every 5 while another device has the vault open, and 1.5 seconds after a save), using the pairing secret shared with each remembered device. Labels include the vault id (`vault|<vault id>|open|<device id>`, and `offer` and `answer` likewise), so they are unguessable to the relay and useless to a paired device without that vault. The `open` note holds, sealed, this device's name and a fingerprint: SHA-256 over every item's id and stamp plus the vault's own stamp. It lasts 100 seconds, is refreshed every 40 seconds or on any change, and is deleted on lock. If two fingerprints differ, the device with the lower id calls the other, they run the ordinary exchange over a new direct link, and the link closes. A pair of states already synced is not tried again, and failures back off from 30 seconds to 5 minutes.

**Two lists of remembered devices.** Devices met in the Send tab are in `localStorage` (`vn-peers`). Devices met through vault sync are in the vault's local record as `vsPeers`, a list of id, name and secret encrypted under `wrapKey`; it is not synced or exported. They are decrypted at unlock, offered in both places, and dropped from memory at lock, when this device's presence notes for them are also deleted. A Send link made through such a device is marked `viaVault`, so it does not add the device to the always-visible list. Pairing the two in Send by short code does, and removes the vault's copy. The other device's random id remains visible in the vault's change stamps and sync bookkeeping, as it always has; its name and secret do not.

**Proof on direct vault sync.** Each side's hello carries a random nonce and an HMAC, under the vault's signing key, over the vault id, device id, nonce and the connection's own fingerprint value. A wrong proof ends the sync before any item is requested. If the two sides do not already share the same pairing secret, both derive a new one from the vault's key, the nonces and the connection.

**Importing a package into an existing vault.** The package's items are stored under a separate `pending:<vaultId>` key and applied at the next unlock through the same merge as sync: each stamped entry must carry a valid signature; entries from packages older than change stamps are accepted only if absent locally and they decrypt under the vault key.

## Automatic backup file

Uses the browser's File System Access feature (Chrome and Edge on desktop). The chosen folder's handle is stored with the vault record on that device. The app writes `vault-notes-<name>-backup.json`, an ordinary package, about 8 seconds after any change, after a sync brings changes in, and before locking. The browser replaces the file only once the new one is completely written. On the first write of a day the existing file is copied to `…-backup-previous.json`. The browser may ask for folder permission again in a new session; the app then shows "Resume backup".

## Files tab

**Vault Notes archive (`.vnfiles`, format 1).** Written and read as a stream.
- Layout: `"VNFILES1"`, header length, header JSON `{v, kdf, z, cs, np}`, then chunks. Each chunk is a length followed by AES-256-GCM ciphertext of up to 1 MiB.
- Key: the passphrase through Argon2id (or PBKDF2 where WebAssembly is blocked), then HKDF with info `"vaultnotes/files/v1"`.
- Each chunk's nonce is a random 4-byte prefix plus a 64-bit counter. Its authenticated data is the SHA-256 of the header plus a last-chunk flag, so reordering, truncation, splicing from another archive and header changes are all detected.
- Contents (optionally deflate-compressed before encryption): `"VNI1"`, a JSON list of `{path, size, modified}`, then every file's bytes in order. Names, sizes and count are inside the encryption.
- Header values outside sane bounds are refused before any work is done. Paths are cleaned on writing and again on reading so nothing lands outside the chosen folder. Duplicate names get a numbered suffix.
- If opening fails part-way, the half-written file is removed and the complete ones are reported.

**Zip.** zip.js 2.8.61 with the browser's own compression and no background workers. Encrypted zips use the WinZip AES-256 scheme (PBKDF2-SHA1, 1000 rounds), so a passphrase under about 65 bits brings up a warning. "Names hidden" stores a plain zip as the single entry `contents.zip` of an encrypted zip. Reading also handles the older ZipCrypto scheme.

**Direct transfer.** Same pairing and WebRTC channel as device-to-device sync. Messages: offer (file list), accept or decline, then per file a header, raw 16 KiB frames and an end marker carrying a fingerprint (SHA-256 of each 1 MiB piece, then SHA-256 of those). The receiver acknowledges bytes written and the sender keeps at most 8 MiB unacknowledged, so a slow disk cannot be overrun. One transfer at a time; either side may send. "Keep encrypted" streams a `.vnfiles` archive made on the fly.

**Text.** Sent over the same channel and held in memory only, or sealed as a one-file archive, base64-encoded in 64-character lines between marker lines so it survives email quoting.

**Output.** Chrome and Edge on desktop write through the File System Access feature. Elsewhere output is collected in memory and saved through a normal download.

## Send tab

Device-to-device transfer of files and text (described under the Files tab, moved here in 0.11.0), plus text by QR code: up to 1,200 bytes of UTF-8 in one byte-mode QR code at error-correction level L, holding the text exactly as typed (not encrypted; any camera can read it). Scanning uses the camera, or a picture of the code.

## Tools tab

A registry of small utilities, none of which store or send anything.

- **Passphrase generator.** Words drawn from the EFF large list (7,776 words, 12.9 bits each) using rejection sampling over `crypto.getRandomValues`, so every word is equally likely. Strength is reported in bits.
- **File fingerprint checker.** Streaming SHA-256 (hash-wasm), compared against a pasted value or between two files.
- **Split a secret.** Shamir's secret sharing over GF(256) (polynomial 0x11b), one polynomial per byte, random coefficients from `crypto.getRandomValues`. A 4-byte SHA-256 checksum is appended to the secret before splitting so a wrong rebuild is detected. Piece format: `VNS1.<set>.<k>.<n>.<x>.<length>.<base32 data>.<check>`; the check catches typing mistakes in a single piece. The secret is padded to a multiple of 32 bytes before splitting so pieces do not reveal its length (format `VNS2`; `VNS1` is still read). Limits: 4,000 bytes, 2 to 16 pieces (the screen offers 2 to 8).
- **Photo detail remover.** JPEG: drops APP1 (EXIF, XMP), APP13, comments, other APPn segments and anything after the end-of-image marker; keeps JFIF, the colour profile, Adobe APP14 and a new minimal EXIF holding only orientation when it is not upright. PNG: drops tEXt, zTXt, iTXt, eXIf, tIME and trailing data. WebP: drops EXIF and XMP chunks and clears their flags. Only blocks on a keep-list survive (PNG: image, palette, transparency, colour and animation chunks; WebP: VP8, VP8L, VP8X, ALPH, ANIM, ANMF, ICCP; JPEG APP0 only when it is JFIF), so unknown data such as C2PA content credentials is dropped. Image data is copied byte for byte. Other formats are redrawn on a canvas and saved as JPEG at quality 0.92.
  Photos added to notes go through the same code unless the vault's `cleanPhotos` setting is off.
- **Keys and signatures.** A person's key is two P-256 pairs: ECDH for encryption, ECDSA for signing. Public card: `VNK1.<name>.<both public keys, 130 bytes>.<check>`. Fingerprint: first 80 bits of SHA-256 of the 130 bytes. Encrypting for a key: one-time ECDH pair, HKDF-SHA-256 with a random 32-byte salt and info bound to both public keys, giving a 256-bit key; a 113-byte header (`VNPK1`, recipient id, one-time public key, salt) is followed by an ordinary Files archive keyed by it (`.vnpk`; text uses the same bytes in an armoured block). Signature: `VNSIG1.<signer keys>.<64-byte ECDSA/SHA-256 signature>.<time>` over a string naming the kind (file or text), the time and the SHA-256 of the content; signed text is normalised for line endings and trailing spaces first. Encryption for a key does not identify the sender. Since 0.35.0: card `VNK2.<name>.<keys>.<ML-KEM-768 public key>.<ECDSA signature over it>.<check>`, header `VNPK2` with the 1,088-byte ML-KEM ciphertext added, and HKDF input = ML-KEM secret ‖ ECDH secret with info bound to both public keys and the ciphertext. The 64-byte ML-KEM seed is random for new keys and derived from the vault's master key for older ones. Signatures are not post-quantum.
  The key pair and the list of people are one record per vault, stored as a note with `kind: 'keys'` and a fixed id, hidden from the notes list, so it is encrypted, synced and backed up by the existing machinery.

## Item types

A note may have `type`: login, card, bank, id, wifi or licence. Its details are entries in the ordinary `fields` list with a fixed `key` (such as `user` or `pass`) and `open: true` where the value is shown plainly; `kind: 'totp'` marks the two-factor code. The type and the fields are parts for combining (all fields together as one). Search covers labels and `open` values only. Generated passwords are 20 characters from 69, by rejection sampling, with at least one of each class.

**Sharing a copy.** A key-encrypted archive (message or `shared-item.vnpk`) whose first entry is `vault-notes-item.json`: `{item, sig}`, where `item` is a JSON string `{v, to, title, body, tags, type, fields, atts[{name, mime, size, sha}]}` and `sig` a signature of kind `item` over its SHA-256. `to` is the recipient's P-256 keys, so a copy cannot be passed on as if addressed to someone else. Attachments follow as `files/<n>` and are checked against `sha`. The receiver takes only known shapes with length limits and gives the item and files new ids.

## Two-factor codes

A sensitive field with `kind: 'totp'` holds a base32 setup key or an otpauth:// link. Codes follow RFC 6238 (HMAC via Web Crypto; 6 to 8 digits; SHA-1, SHA-256 or SHA-512; period 5 to 300 seconds) and are recomputed each second while visible.

## Page hardening

A content security policy is written into the page at build time: `default-src 'none'`, script hashes for the file's own script blocks plus `wasm-unsafe-eval` (for Argon2id and SHA-256), inline styles, `blob:` and `data:` images, and connections only to `api.dropboxapi.com`, `content.dropboxapi.com` and the relay address set in `relay.config.json` (currently `https://vault-notes-relay.pluto48.workers.dev`). Locking a vault clears everything the Tools tab took from it. Key-stretching settings read from a vault header or an archive are bounded (Argon2id up to 256 MiB and 10 passes; PBKDF2 up to 10 million rounds). The passphrase estimate scores dictionary words, years, sequences and repeats as guessable.

## Storage layout (IndexedDB version 2)

- `vaults`: `{id, name, hint, created, header, sk, meta{mt, dv, sig}, fmt, bio{…}, sync{dropbox{appKey, tok, rev, last, err}, base{…}}, dropboxKey, vsPeers, autoBackup{dir, file, last, day, err, need}, settings{autoLock, lastExport}}`
- `items`: `{id, vaultId, type: note|ver|blob|tomb, ref, wk, iv, ct, mt, dv, sig}`; index `sync` on `[vaultId, mt, dv, type]` lists stamps without loading contents.

Browser limits: Chrome and Safari allow a site up to about 60% of the disk; Firefox about 10%. The practical ceiling is that packages are assembled in memory, so a vault used on a phone should stay within a couple of hundred megabytes. Attachments are capped at 50 MB each.

## Tests

Twenty-three suites: encryption core; sync engine with simulated devices; the Files archive format; zip support, cross-checked against the system zip tools and pyzipper; the app in headless Chrome; two browsers through a simulated Dropbox; three browsers syncing directly; vault sync by short code and between remembered devices, including a device that lacks the key; the automatic backup file; the Files and Send tabs in real browsers; secret splitting; photo detail removal, cross-checked with Pillow; the Tools tab, QR text transfer and two-factor codes in real browsers; public-key encryption and signing, cross-checked with Node's crypto; two people exchanging keys, messages, files, signatures and copies of items in real browsers; devices finding each other and connecting through a simulated Dropbox; the relay service against a stand-in store; short codes and remembered devices through the relay in real browsers; the quantum-resistant layer on direct links, including tampering and an older version at the other end; the recovery code in real browsers; photos cleaned as they are added, choosing between versions, and item types; the main screens at phone size (nothing clipped or wider than the screen, no text box under 16px); the security-review fixes (policy enforcement, strength meter, doctored packages, lock clearing, Secret Key not kept, re-keying).

## Not built yet

- QR text longer than one code (multi-part codes); a camera scanner for two-factor setup codes (a picture of the code works today).
- Signing combined with encrypting in one step; merging two devices' changes to the key record.
- Offline use of the hosted web app on iPhone (it loads from the address each time).
- A native iPhone app; KeePass import and export.
- OneDrive or iCloud sync; cleaning up stray files left in Dropbox by an interrupted sync.

## Known limits

- Unreviewed code. Standard primitives and widely used libraries, but no independent security audit. A self-review was done at 0.15.1 and its findings fixed in 0.16.0 to 0.18.0.
- The page is fetched from GitHub Pages each time it is opened, so control of the GitHub account is control of the app. Two-factor sign-in on that account is the mitigation; nothing in the code can close this.
- Personal keys have no expiry or revocation. Dropbox sees each vault's name and hint, and its own version history may keep old encrypted copies of deleted notes. A storage service could move text between a vault's name and hint without detection (cosmetic).
- Not yet tried for real: Dropbox's live service, device-to-device between two physical devices, QR scanning with a camera (pairing codes and text), the real folder and save choosers (automatic backup and the Files tab), file transfer between two physical devices, biometrics beyond one iPhone, Argon2id speed on older phones.
- If two devices change the key record (for example each adds a person) before syncing, the newer change wins and the other is not merged.
- Signatures use P-256, which a large quantum computer could forge.
- Two-factor codes kept beside the password they protect are less of a second factor than codes on a separate device.
- Edits are ordered by time. A wrong clock is corrected only once the relay or Dropbox has been reached; until then, or on devices that use neither, it can win or lose a clash it should not. The losing text is still kept in History.
- A note edited after it was permanently deleted elsewhere comes back, but its deleted attachments do not.
- Browser storage can be cleared by the browser, which is why it is treated as a working copy.
- A compromised device, keylogger or weak passphrase defeats any of this.
