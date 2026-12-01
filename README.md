# Vault Notes

Encrypted notes in a single HTML file, with optional sync and a browser extension. No server, no account. Notes and files are encrypted in the browser before they are stored on the device.

**Status:** personal project, version 0.7.0. The code has automated tests but has **not** had an independent security review. Use it with that in mind.

## Use it

- **Web app:** open `index.html` from an https address, or as a local file in a desktop browser. Everything it needs is inside that one file.
- **Chrome extension:** in `chrome://extensions` turn on Developer mode, choose **Load unpacked**, and pick the `extension/` folder. Works in Chrome, Edge and Brave on desktop.

The web app and the extension each keep their own copy of your vaults. Use sync or a backup package to move a vault between them.

## How it protects notes

- Each vault has its own passphrase and a 128-bit Secret Key generated on the device.
- Passphrase → Argon2id (64 MiB, 3 passes) → combined with the Secret Key through HKDF → wraps a random master key.
- Every note, version and attachment is encrypted with AES-256-GCM under its own random key.
- Backup packages and anything sent by sync contain ciphertext only, never the Secret Key or passphrase.
- Optional biometric unlock uses a device passkey (WebAuthn PRF) and needs an https address.

## Sync (optional, off by default)

Every item carries a change stamp signed with a key derived from the vault's master key, so a storage service can neither forge a deletion nor roll a note back. When two devices change the same note, the later edit wins and the earlier one is kept in that note's History.

- **Dropbox:** uses an *App folder* app you register yourself (Scoped access; permissions `files.metadata.read`, `files.content.read`, `files.content.write`). Sign-in is PKCE with the copy-code flow; no app secret is used. The folder holds `index.json`, batched `seg/*.json` files and one file per attachment.
- **Device to device:** two browsers on the same network pair by exchanging two codes (QR or paste) and connect directly over WebRTC with no relay servers configured.

## Build and test

```
node build.js          # builds index.html and the extension/ folder
node test-core.js      # encryption core
node test-sync.js      # sync engine with simulated devices
node test-e2e.js       # the app in headless Chrome
node test-dropbox.js   # two browsers through a simulated Dropbox
node test-peer.js      # three browsers syncing directly
node test-ext.js       # the extension loaded into Chrome
```

The browser tests need Playwright and Chrome. The Dropbox test runs against a simulation of Dropbox's documented HTTP behaviour, not the real service.

| File | What it is |
|---|---|
| `core.js` | encryption core |
| `sync.js` | change tracking and merge engine |
| `dropbox.js` | Dropbox as a sync folder |
| `peer.js` | device-to-device connection and exchange |
| `app.src.html` | interface and app logic |
| `extension-src/` | extension manifest, background script, icons |
| `vendor/` | hash-wasm 4.12.0 Argon2 (MIT), qrcode-generator 1.4.4 (MIT), jsQR 1.4.0 (Apache-2.0) |
| `index.html`, `extension/` | built output |
