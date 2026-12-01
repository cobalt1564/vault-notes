# Vault Notes

Encrypted, local-only notes in a single HTML file. No server, no account. Notes and files are encrypted in the browser before they are stored on the device, and nothing is sent anywhere.

**Status:** personal project, version 0.6.0. The code has automated tests but has **not** had an independent security review. Use it with that in mind.

## Use it

Open `index.html` from an https address or as a local file in a desktop browser. Everything the app needs is inside that one file.

## How it protects notes

- Each vault has its own passphrase and a 128-bit Secret Key generated on the device.
- Passphrase → Argon2id (64 MiB, 3 passes) → combined with the Secret Key through HKDF → wraps a random master key.
- Every note, version and attachment is encrypted with AES-256-GCM under its own random key.
- Backup packages contain ciphertext only, never the Secret Key.
- Optional biometric unlock uses a device passkey (WebAuthn PRF) and needs an https address.

## Build and test

```
node build.js        # inlines core.js and the Argon2 library into index.html
node test-core.js    # encryption core
node test-e2e.js     # full run in headless Chrome (needs Playwright and Chrome)
```

- `core.js`: encryption core
- `app.src.html`: interface and app logic
- `vendor/`: hash-wasm 4.12.0 Argon2 build (MIT, © Dani Biro)
- `index.html`: the built app

Each release is tagged (`v0.1.0` onwards).
