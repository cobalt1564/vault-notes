# Vault Notes changelog

Every change gets a version number (shown on the app's first screen and in Settings), an entry here, and its own commit in the repository.

Live app: https://cobalt1564.github.io/vault-notes/ · Source: https://github.com/cobalt1564/vault-notes

**Release status:** the live web app is at 0.8.0.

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
