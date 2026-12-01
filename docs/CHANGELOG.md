# Vault Notes changelog

Every change gets a version number (shown on the app's first screen and in Settings), an entry here, and its own commit in the repository.

Live app: https://cobalt1564.github.io/vault-notes/ · Source: https://github.com/cobalt1564/vault-notes

**Release status:** the live web app is at 0.15.1.

## 0.15.1 (1 Dec 2026)
- The "Connect Dropbox" screen is rewritten as two parts with numbered steps: making the Dropbox folder (once ever) and connecting a device (once per device). It links straight to the Dropbox App Console, says which buttons to press and which to ignore, and explains the approval screen.

## 0.15.0 (1 Dec 2026) Two-factor codes in notes
- A note's sensitive fields can now include a two-factor code: paste the setup key or the otpauth:// link a site gives you, or use a picture of its QR code, and the note shows the current sign-in code with a countdown.
- The setup key is encrypted with the note like any other field, and synced and backed up with it.
- Supports 6 to 8 digits, SHA-1, SHA-256 and SHA-512, and custom periods. Checked against the published RFC 6238 test values.
- Codes depend on the device clock being right.

## 0.14.0 (1 Dec 2026) Keys and signatures
- New tool: create a personal key, kept encrypted inside a vault. Share the public half as text or a QR code; add other people's public keys and compare fingerprints.
- Encrypt text for a person so only their key opens it, with no passphrase to pass on. Sign text or files; check signatures (checking works without a vault open).
- Files tab: "Encrypt for a person" makes a .vnpk file that only their key opens. "Open" recognises these.
- The key record syncs and is backed up with the vault, and is not shown among the notes.
- Uses P-256 (ECDH for encryption, ECDSA for signatures) from the browser's built-in cryptography. Cross-checked against Node's crypto module.
- Note: P-256 is not resistant to future quantum computers. Vault contents are unaffected (they use symmetric encryption only), but things encrypted for a key do not have that protection.

## 0.13.0 (1 Dec 2026) Photo detail remover and text by QR code
- New tool: removes the hidden details from photos (location, date, camera model, author, comments, editing history, and anything stuck on after the picture such as a short video clip). The original is not changed.
- JPEG, PNG and WebP are trimmed without re-compressing, so the picture is identical. Only the "which way up" flag is kept. Other picture types are redrawn and saved as JPEG.
- Send tab: short text (up to about 1,200 characters) can be shown as a QR code and scanned on another device with no network. A picture of the code can be used where the camera cannot.
- Checked with an independent imaging library: pixels identical before and after, details gone.

## 0.12.0 (1 Dec 2026) Split a secret into pieces
- New tool: split any secret into 2 to 8 pieces where a chosen number of them rebuild it (for example any 2 of 3). Fewer pieces reveal nothing.
- Vault Settings has "Split the Secret Key into pieces", which asks for the passphrase and then hands the key to the tool. Intended for the Legacy vault.
- Each piece carries a check for typing mistakes and a set code; the rebuilt secret is checked before it is shown. Pieces can be saved as printable sheets.
- Uses Shamir's secret sharing, written for this app and tested against every combination of pieces.

## 0.11.0 (1 Dec 2026) Four tabs, passphrase generator, fingerprint checker
- The app is now organised as Notes, Files, Send and Tools. Device-to-device file and text transfer moved from Files to Send. No features were removed.
- New tool: passphrase generator using the EFF large word list, with a strength reading. "Suggest a strong one" appears when creating a vault.
- New tool: file fingerprint checker (SHA-256), to confirm a download is genuine or that two files are identical. Large files are read in pieces.
- Bundles the EFF large word list (CC BY 3.0 US) and the hash-wasm SHA-256 build (MIT).

## 0.10.0 (1 Dec 2026) Zip support in the Files tab
- "Encrypt or zip to one file" now offers four formats: the Vault Notes file, an AES-256 zip, an AES-256 zip with names hidden (a zip inside an encrypted zip), and a plain zip.
- Any zip can be opened, including password-protected ones made by other software.
- Zip passphrases must be longer than for the Vault Notes format, because zip's own password protection is much weaker against guessing.
- A zip containing file names built to land outside the chosen folder is refused.
- On browsers that hold received files in memory, several files can be saved as one zip.
- Zips made here were checked against the system's unzip tool and an independent AES-zip implementation, and zips made by those tools open here.
- Uses zip.js 2.8.61 (BSD-3-Clause), bundled.

## 0.9.0 (1 Dec 2026) Files tab
- A Files tab beside Notes. It works without a vault and never touches vault keys or vault storage.
- **Encrypt to a file:** files and folders are sealed into one `.vnfiles` archive with a passphrase. Names, sizes and the number of files are hidden. Optional compression.
- **Open:** the right passphrase is required; damage, tampering and a cut-short file are detected; no half-written files are left behind.
- **Send to another device:** pair two devices with a code and send files straight across, as many as you like, with folders intact. Each file is checked against a fingerprint on arrival. "Keep encrypted on arrival" delivers a sealed archive instead of readable files.
- **Text:** send text straight to the paired device, or turn it into an encrypted block that can be pasted into an email or chat and decrypted with a passphrase.
- In Chrome and Edge on a computer, output is written straight to disk, so very large files are fine. Other browsers hold files in memory first.
- Nothing in this tab is stored by the app.
- Tested between browsers on one machine, with stand-ins for the save and folder choosers. Not yet tried between two physical devices.

## 0.8.0 (1 Dec 2026) Automatic backup file
- In Chrome and Edge on a computer, a vault can keep a backup file up to date in a folder you choose (Settings, under Recovery and backup).
- The file is an ordinary encrypted backup package, rewritten a few seconds after every change and when the vault locks. It restores through "Import package".
- The first write of each day keeps the earlier file as a "previous" copy, so there are two files at most.
- If the browser wants permission for the folder again, a "Resume backup" button appears in the top bar.
- Not available on iPhone or in Safari and Firefox, which cannot write to a chosen folder.
- Tested with a stand-in folder; the real folder chooser has not been exercised.

## 0.7.1 (1 Dec 2026)
- Removed the Chrome extension. It needed either Chrome's developer mode or a store listing with a review for every update, and the web app already does everything it did.

## 0.7.0 (1 Dec 2026) Chrome extension (withdrawn in 0.7.1)
- The app packaged as a browser extension with a popup and a tab view, staying unlocked between openings. The code remains in the repository history at this version.

## 0.6.0 (1 Dec 2026) Device-to-device sync
- Two devices on the same network pair by exchanging two codes (QR or paste) and connect directly, with nothing stored anywhere else.
- A new device can receive a whole vault this way from the first screen, after entering the Secret Key and passphrase.
- Only differences move; deletions carry across; a note changed on both devices keeps the later text and files the earlier one in History.
- Not yet tried between real devices or with a real camera.

## 0.5.0 (1 Dec 2026) Sync engine and Dropbox
- Optional Dropbox sync per vault, through an app folder registered by the user. Only encrypted data is sent.
- Sign-in uses Dropbox's copy-the-code flow with no app secret. The sign-in is stored encrypted under the vault key.
- "Add from Dropbox" on the first screen brings an existing vault to a new device.
- Syncs after unlocking, a few seconds after each save, every minute while open, and on demand.
- Every item now carries a signed change stamp, and deletions leave signed markers, so the storage service cannot forge a deletion or roll a note back.
- Backup packages now include change stamps, deletion markers and the Dropbox app key (package format 2). Importing with Merge keeps whichever copy is newer.
- The Dropbox app key is shown on the recovery sheet and in Settings.
- Existing vaults are upgraded in place on first unlock. The upgrade adds information and rewrites no contents.
- Tested against a simulation of Dropbox, not the real service.

## 0.4.3 (1 Dec 2026)
- Each vault on the first screen now has a Delete button, so a vault can be removed without unlocking it.
- Deleting asks you to type the vault's name, shows when it was last backed up, and offers to export a backup first.
- Vault cards stack their buttons on narrow screens.

## 0.4.2 (1 Dec 2026)
- Fixed: biometric unlock, a hint, or a passphrase or Secret Key change made in the same session a vault was created was not picked up after locking, until the page was reloaded.
- Vault settings are now re-read from storage every time a vault locks.

## 0.4.1 (1 Dec 2026)
- Biometric setup no longer triggers a passkey prompt where it cannot work (a locally saved file, or inside a preview). It explains why instead.
- Where it can work, the setup screen says up front that the device will offer to create a passkey, and what it is for.

## 0.4.0 (1 Dec 2026)
- Argon2id now turns the passphrase into the key for new vaults (64 MiB of memory, 3 passes), replacing PBKDF2.
- The Argon2 library (hash-wasm 4.12.0, MIT) is bundled inside the file. Its output was checked against a separate implementation.
- Existing vaults keep opening as before. Settings offers "Upgrade to Argon2id".
- An upgraded or new vault needs version 0.4.0 or later on every device that opens it.

## 0.3.0 (1 Dec 2026)
- Biometric unlock through the device's passkey system, per vault and per device, in three modes: biometrics only, biometrics + PIN, biometrics + passphrase.
- The passphrase always works as a fallback and is asked for every 14 days in the first two modes.
- Needs the app opened from an https address.

## 0.2.1 (1 Dec 2026)
- Warnings and confirmation steps when changing the passphrase or Secret Key.
- A new passphrase is refused if the vault's hint gives it away.

## 0.2.0 (1 Dec 2026)
- Optional passphrase hint per vault. Change the Secret Key while unlocked.
- Unlock screen can take a different Secret Key. Spaces in passphrases are allowed and count.
- Fixed folder and tag navigation; added a full automated browser test.

## 0.1.0 (30 Nov 2026)
- First build: vaults with passphrase + Secret Key, notes, folders, tags, sensitive fields, attachments, version history, trash, backup packages, auto-lock, quick-lock PIN.
- File format v1.
