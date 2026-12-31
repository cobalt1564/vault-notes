# Vault Notes

Encrypted notes, plus tools for encrypting and moving files, in a single HTML file. No server, no account. Notes and files are encrypted in the browser before they are stored on the device.

**Status:** personal project, version 0.37.0. The code has automated tests but has **not** had an independent security review. Use it with that in mind.

## Use it

Open `index.html` from an https address, or as a local file in a desktop browser. Everything it needs is inside that one file.

## How it protects notes

- Each vault has its own passphrase and a 128-bit Secret Key generated on the device.
- Passphrase → Argon2id (64 MiB, 3 passes) → combined with the Secret Key through HKDF → wraps a random master key.
- Every note, version and attachment is encrypted with AES-256-GCM under its own random key.
- Backup packages and anything sent by sync contain ciphertext only, never the Secret Key or passphrase.
- Optional biometric unlock uses a device passkey (WebAuthn PRF) and needs an https address.

## Files tab

Works without a vault and stores nothing.

- **Encrypt or zip to one file.** The `.vnfiles` format (Argon2id, AES-256-GCM in 1 MiB chunks, streamed) hides names, sizes and file count. Standard zips are also offered: AES-256, AES-256 with names hidden, or plain.
- **Open** `.vnfiles` archives and any zip, including password-protected ones.
- **Send to another device** over a direct connection, with a fingerprint check per file and an option to keep the contents encrypted on arrival.
- **Text**: sent to the paired device, or sealed as a block that can be pasted anywhere.

## Sync (optional, off by default)

Every item carries a change stamp signed with a key derived from the vault's master key, so a storage service can neither forge a deletion nor roll a note back. When two devices change the same note, the later edit wins and the earlier one is kept in that note's History.

- **Dropbox:** uses an *App folder* app you register yourself (Scoped access; permissions `files.metadata.read`, `files.content.read`, `files.content.write`). Sign-in is PKCE with the copy-code flow; no app secret is used. The folder holds `index.json`, batched `seg/*.json` files and one file per attachment.
- **Device to device:** two browsers on the same network pair by exchanging two codes (QR or paste) and connect directly over WebRTC with no relay servers configured. With a relay set up, three-word codes replace the long ones, and devices that have met sync by themselves whenever both have the same vault unlocked.

## Build and test

```
node build.js          # builds index.html
node test-core.js      # encryption core
node test-sync.js      # sync engine with simulated devices
node test-files.js     # the .vnfiles archive format
node test-zip.js       # zip support (needs unzip, zip and Python's pyzipper)
node test-tools.js     # secret splitting and two-factor codes
node test-pk.js        # public-key encryption and signing
node test-imgclean.js  # photo detail removal (needs Python's Pillow)
node test-e2e.js       # the app in headless Chrome
node test-dropbox.js   # two browsers through a simulated Dropbox
node test-peer.js      # three browsers syncing directly
node test-backup.js    # the automatic backup file
node test-files-ui.js  # the Files and Send tabs in real browsers
node test-tools-ui.js  # the Tools tab, QR text transfer, two-factor codes
node test-keys-ui.js   # two people exchanging keys, messages, files and signatures
node test-security.js  # fixes from the security review
node test-meet.js      # devices connecting through a simulated Dropbox, no code
node test-relay.js     # the relay service, with stand-in storage
node test-relay-ui.js  # short codes and remembered devices through the relay
node test-mobile.js    # the main screens at phone size
node test-items.js     # what can be put in a note: photos cleaned on the way in, item types
node test-pq.js        # the quantum-resistant layer on direct connections, also against the version before it
node test-recovery.js  # the recovery code
node test-vault-sync.js # vault sync by short code and between remembered devices
```

The browser tests need Playwright and Chrome. The Dropbox test runs against a simulation of Dropbox's documented HTTP behaviour, not the real service.

| File | What it is |
|---|---|
| `core.js` | encryption core |
| `sync.js` | change tracking and merge engine |
| `dropbox.js` | Dropbox as a sync folder |
| `peer.js` | device-to-device connection and exchange |
| `files.js` | streaming encrypted archive format |
| `zips.js` | standard zip creation and extraction |
| `tools.js` | passphrase generator, secret splitting, two-factor codes |
| `imgclean.js` | hidden-detail removal for JPEG, PNG and WebP |
| `pk.js` | public keys: encrypting for a person, signing and checking |
| `app.src.html` | interface and app logic |
| `vendor/` | hash-wasm 4.12.0 Argon2 (MIT), qrcode-generator 1.4.4 (MIT), jsQR 1.4.0 (Apache-2.0), zip.js 2.8.61 (BSD-3-Clause, licence text included), hash-wasm 4.12.0 SHA-256 (MIT), EFF large word list (CC BY 3.0 US) |
| `index.html` | built output |
