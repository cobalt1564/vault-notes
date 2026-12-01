# Vault Notes: design spec

Encrypted notes app. One self-contained HTML file that runs in a modern browser. No server and no account. Nothing leaves the device unless sync is switched on, and then only as ciphertext.

Current version: **0.8.0** (see `CHANGELOG.md`). File format: **v1**. Package format: **2**.

Live app: https://cobalt1564.github.io/vault-notes/ · Source: https://github.com/cobalt1564/vault-notes

## Decisions

| Topic | Decision |
|---|---|
| Platform | Single HTML page hosted on GitHub Pages (needed for iPhone and biometrics); also usable as a local file on desktop. |
| Chrome extension | Built in 0.7.0, removed in 0.7.1. Installing needed developer mode or a store listing with a review per update; judged not worth the upkeep. |
| Storage | Browser IndexedDB on each device, treated as a working copy. Durable copies are Dropbox sync, the automatic backup file on desktop, and exported packages. |
| Vaults | Each vault is self-contained: own passphrase, own Secret Key, own data, opened independently. |
| Legacy | A separate Legacy vault with its own Secret Key, so its recovery sheet opens nothing else. |
| Secret Key | 128 random bits generated on the device, combined with the passphrase. Remembered per device after first entry. |
| Passphrase | Spaces allowed and significant. Unicode normalised (NFKC). Minimum strength enforced. |
| Key derivation | Argon2id (64 MiB, 3 passes) for new vaults; PBKDF2 vaults upgrade in place. |
| Hint | Optional per vault, stored unencrypted, shown on the unlock screen. |
| Unlock options | Passphrase; biometrics; biometrics + PIN; biometrics + passphrase. Per vault, per device. |
| Recovery | Version history, 30-day trash, backup packages, automatic backup file. No passphrase reset exists. |
| Sync | Optional per vault: Dropbox, device-to-device, or both. Off by default. |
| Dropbox app key | Not kept in the repository. Entered once per device; printed on the recovery sheet; carried in packages. |
| Credential changes | Passphrase and Secret Key can be changed while unlocked, behind warnings and confirmation. |
| Hosting | Nothing else should be published under `cobalt1564.github.io`: browsers share a site's storage across every page at that address. |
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

**Biometric unlock** uses a passkey with the WebAuthn PRF extension. Biometrics: `HKDF(prf)` wraps MK. Biometrics + PIN: `HKDF(prf ‖ PBKDF2(PIN))` wraps MK. Biometrics + passphrase: `HKDF(prf)` wraps the Secret Key, which is removed from readable storage. The first two modes require the passphrase every 14 days.

## Sync design

- **Change stamps.** Every item has `mt` (time of last change, never going backwards on a device), `dv` (device id) and `sig = HMAC(macKey, id | type | ref | mt | dv | SHA-256(ciphertext))`.
- **Deletion markers.** A permanent delete replaces the item with a signed marker (`type: tomb`) holding no content.
- **Merge rule.** For each item the higher stamp wins. If both copies of a *note* changed since the two sides last agreed, the losing copy is decrypted and filed as a History version under an id derived from the note id and its stamp, so every device files it once.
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

## Automatic backup file

Uses the browser's File System Access feature (Chrome and Edge on desktop). The chosen folder's handle is stored with the vault record on that device. The app writes `vault-notes-<name>-backup.json`, an ordinary package, about 8 seconds after any change, after a sync brings changes in, and before locking. The browser replaces the file only once the new one is completely written. On the first write of a day the existing file is copied to `…-backup-previous.json`. The browser may ask for folder permission again in a new session; the app then shows "Resume backup".

## Storage layout (IndexedDB version 2)

- `vaults`: `{id, name, hint, created, header, sk, meta{mt, dv, sig}, fmt, bio{…}, sync{dropbox{appKey, tok, rev, last, err}, base{…}}, dropboxKey, autoBackup{dir, file, last, day, err, need}, settings{autoLock, lastExport}}`
- `items`: `{id, vaultId, type: note|ver|blob|tomb, ref, wk, iv, ct, mt, dv, sig}`; index `sync` on `[vaultId, mt, dv, type]` lists stamps without loading contents.

Browser limits: Chrome and Safari allow a site up to about 60% of the disk; Firefox about 10%. The practical ceiling is that packages are assembled in memory, so a vault used on a phone should stay within a couple of hundred megabytes. Attachments are capped at 50 MB each.

## Tests

Six suites: encryption core; sync engine with simulated devices; the app in headless Chrome; two browsers through a simulated Dropbox; three browsers syncing directly; the automatic backup file.

## Not built yet

- Shared recovery (split a key into pieces, any two of three unlock).
- Offline use of the hosted web app on iPhone (it loads from the address each time).
- A native iPhone app; KeePass import and export.
- OneDrive or iCloud sync; cleaning up stray files left in Dropbox by an interrupted sync.

## Known limits

- Unreviewed code. Standard primitives and widely used libraries, but no independent security audit.
- Not yet tried for real: Dropbox's live service, device-to-device between two physical devices, QR scanning with a camera, the real folder chooser for automatic backup, biometrics beyond one iPhone, Argon2id speed on older phones.
- Sync relies on device clocks to order edits. A device with a badly wrong clock can win or lose a clash it should not; the losing text is still kept in History.
- A note edited after it was permanently deleted elsewhere comes back, but its deleted attachments do not.
- Browser storage can be cleared by the browser, which is why it is treated as a working copy.
- A compromised device, keylogger or weak passphrase defeats any of this.
