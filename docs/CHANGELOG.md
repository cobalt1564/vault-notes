# Vault Notes changelog

Every change gets a version number (shown on the app's first screen and in Settings), an entry here, and its own commit in the repository.

Live app: https://cobalt1564.github.io/vault-notes/ · Source: https://github.com/cobalt1564/vault-notes

**Release status:** the live web app is at 0.37.0, with the relay switched on.

## 0.37.0 (31 Dec 2026) Share a copy of one item
- Any saved item has a "Share a copy" button. It encrypts that one item for a person whose public key you have added, either as text to paste into a chat or email, or as a file, which can include the item's attachments.
- Only that person can open it. They see what it is and who it is from, and choose whether to add it to their vault, where it becomes their own copy with the right type and fields.
- If you have a key, the copy is signed, and the other person is told whether the signature is yours. A signed copy passed on to someone else does not count as addressed to them.
- It is a copy as it is at that moment: later changes do not follow, its History and folder are not included, and it cannot be taken back. For things a family keeps using together, a shared vault is the better fit.
- Both people need this version.

## 0.36.0 (31 Dec 2026) Logins, cards and other item types
- The + button beside New note adds a Login, Card, Bank account, Identity document, Wi-Fi network or Software licence, each with the right fields. Secret ones are hidden until you press Show, and everything has a Copy button.
- **Login:** a button that makes a strong password, two-factor codes, an Open button for the website, and a note when the password is weak or used for another login too.
- **Wi-Fi:** a QR code that lets a phone join by pointing its camera at it.
- An existing note can be turned into one of these (Kind of item, at the bottom of the editor), keeping its text, fields and files.
- Each kind you use gets its own entry in the side list. Search finds usernames, websites and other details that are not hidden, never the hidden ones.
- Older versions of the app show these items as notes with sensitive fields, and nothing is lost if they are edited there.
- The app cannot fill in websites for you or store passkeys for them; browsers do not let a web page do either.

## 0.35.0 (31 Dec 2026) Protection against future quantum computers
- **Send and direct sync:** everything between two connected devices is now encrypted a second time with a key agreed by ML-KEM-768, a standard designed to withstand quantum computers. A recording made today would stay closed unless both layers are broken. Both devices need this version; otherwise the connection works as before and says so.
- **Personal keys:** new keys have an ML-KEM-768 half as well, and things encrypted for them need both halves broken. An existing key gets its second half by itself the first time Keys and signatures is opened. Its fingerprint does not change.
- Public keys are longer (they start with VNK2). People who already have your key should add the new one; until then what they send you is protected as before. Things encrypted for older keys still open.
- Signatures are still P-256 only. A quantum computer would have to exist at the time to forge one, so nothing signed today is at risk from a recording.
- **Fixed:** about one in 600 suggested passphrases was called weak because a word like "unwelcome" contains a common password.
- Bundles @noble/post-quantum 0.8.2 (MIT).

## 0.34.0 (31 Dec 2026) Changes from two devices are combined
- When a note was changed on two devices before they synced, changes to different parts are now both kept: for example a new title on one and new text on the other. Tags and files added or removed on either side are combined one by one.
- If the same part changed on both, you see the later one and the note asks you to choose: keep it, use the other one, or for text keep both. The other version stays in History whatever you pick.
- Sensitive fields count as one part, so one device's user name is never mixed with the other's password.
- A note moved to Trash on one device but edited on the other comes back.
- If a sync arrives while you are typing, changes to other parts come in without disturbing your text. Before, saving put those parts back as they were.
- Needs this version on both devices. With an older version, or a note last saved by one, the later note is kept whole and the other goes to History, as before.

## 0.33.0 (31 Dec 2026) Photos are cleaned when added
- Photos added to a note have their hidden details (where, when and on what they were taken) removed first. JPEG, PNG and WebP keep exactly the same picture; HEIC and a few others are redrawn as JPEG. GIFs and drawings are left alone.
- On by default. A switch in the vault's Settings turns it off for that vault on that device.
- Photos already in notes are not changed. If a photo cannot be read on the device, it is kept whole and you are told.

## 0.32.0 (31 Dec 2026) Recovery code
- A vault can have a recovery code: 30 characters, made in Settings under Recovery and backup. It opens the vault without the passphrase or Secret Key, for when either is lost. Off unless you make one.
- Using it sets a new passphrase before the vault opens. If the device does not hold the Secret Key, the vault also gets a new one.
- The code can be printed, or split between people with the existing splitter so that, for example, any 2 of 3 must come together.
- It can be replaced or turned off at any time, and that carries to other devices when they sync. Backup packages made while a code was on can still be opened with that code.
- **Fixed:** two devices connected by a code occasionally did not remember each other, because a message sent in the first moments was lost. It is now repeated until answered.
- Every device needs this version to use a code. Older versions ignore it.

## 0.31.0 (30 Dec 2026) Wrong clocks
- **Fixed:** a device with a wrong clock could win clashes it should have lost, and passed its wrong time on to the other devices it synced with.
- The app now learns the real time from the relay or Dropbox while syncing (or from another device that has) and stamps edits with that. Changes already stamped in the future are corrected, not thrown away.
- A device more than 5 minutes out says so, once when it finds out and in Settings > Sync until its clock is right. If two devices sync directly and neither knows the real time, you are told their clocks differ.
- The relay's replies now include the time. Devices on older versions are unaffected.

## 0.30.0 (25 Dec 2026) Compare a version with the note now
- History has a "Changes since then" view. It shows the note's text with what was added after that version in green and what has been removed since in red, word by word.
- Below the text it lists other differences: title, folder, tags, sensitive fields added, removed or changed (by name only, never their values) and files added or removed.
- "This version" still shows the old version in full, and Restore works as before.

## 0.29.0 (24 Dec 2026) Phone layout
- **Fixed:** on a phone, Settings and other pop-ups were cut off down the right-hand side: long buttons, text and the Done button ran past the edge. Long buttons now wrap.
- **Fixed:** tapping some text boxes (pairing codes, short codes, search) made an iPhone zoom in, because their text was under 16px.
- The top bar in a vault is tidier on a phone: name and buttons on one line, search and New note on the next. A note's buttons fit on one line.
- When a passkey is refused, the app now suggests locking and unlocking the password manager. That has sometimes, not always, cleared "This passkey could not be used to sign in" from 1Password in Edge on iPhone; the cause is not yet known.
- Small buttons and links are bigger targets on touch screens, and the page fits the visible screen when the browser's toolbars show.

## 0.28.2 (24 Dec 2026)
- The vault's Settings > Sync now shows the name this device goes by, with a Rename button (it was only in the Send tab).
- A new name reaches your other devices within a few seconds while they have the vault unlocked, without waiting for the next change to sync.

## 0.28.1 (24 Dec 2026)
- **Fixed:** on a device set up with "Use a passkey I already have", unlocking could be refused by the password manager ("This passkey could not be used to sign in", seen with 1Password in Edge). Unlocking now asks for a reused passkey the same way setup did, which the password manager accepted.
- Devices already set up that way: on the unlock screen choose "Passkey refused? Choose it yourself" once. The app remembers after that.
- Not confirmed with the real 1Password yet.

## 0.28.0 (24 Dec 2026) Vault devices belong to the vault
- Devices met by syncing a vault are now remembered inside that vault, encrypted, instead of in the list anyone using the browser can see. Their names and pairing keys are no longer readable in browser storage.
- While the vault is unlocked they are also offered in the Send tab, under "From your vault". When it locks they disappear from the screen and from memory. Both devices need that vault unlocked to connect this way.
- Devices met in the Send tab are listed all the time, as before. One met both ways is in that list and still syncs the vault.
- If the vault locks while a connection is open, the connection is left to finish.
- Devices can be forgotten from the vault's Settings as well as from Send.
- **Fixed:** when a connection broke in the middle of a transfer, the sending device could forget the transfer instead of pausing it, so it never carried on. It depended on timing, and was there since 0.22.0.
- Devices remembered before this version stay in the always-visible list, because how they were met was not recorded. To move one, forget it on both devices and sync the vault with a code.

## 0.27.0 (23 Dec 2026) Vaults sync between your devices by themselves
- **Short codes for vault sync.** "Sync with another device" and "Receive from another device" now offer a three-word code, with the QR and long code still there. Without a relay, only the long form is shown.
- **Remembered devices.** Devices that have synced a vault remember each other, as in the Send tab, and the two lists are shared. Whenever two remembered devices on the same network both have the same vault unlocked, they sync by themselves, usually within about 10 to 15 seconds of a change.
- Settings lists each remembered device with its state and a "Sync now" button. Syncing by itself can be switched off per vault, per device.
- When syncing a vault, each device now proves it holds the vault's key over that very connection, so there are no safety words to compare and a device in the middle is refused. If the other device runs an older version, the words are still shown.
- At most 12 devices are remembered (was 20).

## 0.26.0 (23 Dec 2026) Notes open for reading
- A saved note now opens in a read view: title, folder and tags, text, sensitive fields (hidden until you press Show) and files, with nothing that can be changed by accident. Tick boxes still work there.
- Press Edit to change it and Done to save and go back to reading. New notes still start in editing. Notes in Trash are read-only.

## 0.25.3 (22 Dec 2026)
- **Fixed:** a Secret Key you choose was kept readable in the browser's storage (since 0.25.1). The device now keeps only a scrambled code worked out from it. Your words are encrypted inside the vault and shown exactly as typed, only while it is unlocked.
- Devices that stored the words readable are put right the next time the vault is unlocked.

## 0.25.2 (22 Dec 2026)
- **Fixed:** if two devices reconnected very quickly after a drop, the sender could forget it was part-way through a transfer, so the rest never arrived.
- **Fixed:** a file that finished arriving at the moment the link dropped could be sent, and saved, twice.

## 0.25.1 (22 Dec 2026)
- A Secret Key you choose is now kept, shown, copied and printed exactly as you typed it, instead of being turned into a V1 code.
- Vaults given a chosen key in 0.25.0 still open with the V1 code shown then, or with the words that were typed.

## 0.25.0 (22 Dec 2026) Your choice of password and Secret Key
- Any password or passphrase is accepted, however short. Weak ones, and hints that give the password away, get one clear warning and a "Use it anyway" button. This covers vaults, encrypted files, zips and text.
- You can choose your own Secret Key when creating a vault, changing the Secret Key or re-keying. A generated key is still the default and is much stronger.
- Vault screens show two strength readings: the password alone (someone gets into your device) and password plus Secret Key (someone gets your Dropbox or backup file).
- A chosen Secret Key is turned into the standard V1 form, which is what is stored and printed. Either form opens the vault. Devices on older versions only accept the V1 form.

## 0.24.4 (20 Dec 2026)
- **Fixed:** renaming a device was not picked up by devices that already remembered it. The new name now carries across at once if the two are connected, and otherwise the next time they connect.

## 0.24.3 (20 Dec 2026)
- **Fixed:** a device could miss the other's greeting when it arrived a moment before the connection was fully set up. It then did not know who it was connected to, so it could not remember the device or reconnect after a drop. Early messages are now kept and delivered.

## 0.24.2 (20 Dec 2026)
- After a connection drops, the Send tab now says what the automatic reconnect is doing: waiting for the other device, which side will call, which try it is on, why the last try failed, or why reconnecting is not possible.

## 0.24.1 (20 Dec 2026)
- Connecting with a short code now shows which step it is on (finding the other device, sending the reply, making the direct connection), and says plainly when the two devices found each other but could not connect directly.

## 0.24.0 (20 Dec 2026) Shorter short codes
- Short codes are now three words of five letters or fewer, such as "acid jot shady", instead of four words from the full list. There are about 2 billion possible codes, still far too many to work through in the 5 minutes a code lasts.
- When entering a code, the first few letters of each word are enough once only one word starts that way, and a line under the box shows what each word will complete to.
- A four-word code shown by a device still on an older version can still be entered.

## 0.23.0 (20 Dec 2026) Relay switched on
- The app now uses the relay at `https://vault-notes-relay.pluto48.workers.dev` (Cloudflare Workers). The Send tab offers "Show a short code" and "Enter a short code", and devices that have connected once remember each other.
- The page's security policy allows that address and no other new one.
- A settings file at the top of the repository makes Cloudflare deploy only the relay code, even when the Worker's root directory is left blank.
- Short codes do not work from a locally saved copy of the app, because the relay only accepts the GitHub Pages address. Long codes and Dropbox still work there.

## 0.22.1 (8 Dec 2026) Relay can run on Cloudflare
- The relay now has a Cloudflare Workers version alongside the Vercel one. It keeps its notes in a Durable Object's built-in database, so there is no separate storage service to set up. Steps are in `relay/README.md`.
- The service logic is shared between the two versions (`relay/core.js`). The app itself is unchanged.
- Tested against a real SQL engine and a simulated request flow; not yet run on Cloudflare.

## 0.22.0 (1 Dec 2026) Interrupted transfers carry on
- A file transfer cut off by a lost connection is now paused, not abandoned. Files that fully arrived are kept and are not sent again; when the two devices are connected again the rest carries on by itself, into the same place, with no need to accept a second time.
- The one file that was part-way through is sent again from its start (there is no resuming inside a file yet).
- This works automatically where the devices can find each other again by themselves (through Dropbox or the relay). After pairing by long code, pair the two devices again and the transfer carries on.
- While two devices are connected the screen is kept awake, which removes the commonest cause of drops on a phone. Switching to another app still pauses the page.
- A dropped link is now redialled for much longer (up to 40 tries) while both devices have the Send tab on screen.

## 0.21.0 (1 Dec 2026) Reuse an existing passkey for biometric unlock
- Biometric setup has a new tick box, "Use a passkey I already have". With a password manager that syncs passkeys (1Password, Apple Passwords), a second device can pick the passkey made on the first instead of creating another, so there is one entry per vault instead of one per device.
- If the chosen passkey will not release a key in that browser, the app says so and a new one can be created as before.
- Tested with a simulated passkey only.

## 0.20.1 (1 Dec 2026)
- **Fixed:** an automatic backup folder inside Dropbox filled up with numbered copies, "(1)", "(2)" and so on. The backup file is now rewritten only when the vault has actually changed, and choosing a folder that looks synced (Dropbox, OneDrive, iCloud Drive, Google Drive) shows a warning first.
- Synced folders can still keep a copy per real change; a plain local folder is the right place for the automatic backup.

## 0.20.0 (1 Dec 2026) Short codes and remembered devices through a relay
- A small relay service (the `relay` folder, for Vercel) lets devices that do not share a Dropbox find each other.
- **Short code:** one device shows four words, the other types them, and they connect. The code works once and lasts 5 minutes.
- **Remembered devices:** after a verified connection the two devices agree a secret and remember each other by name. From then on they show as "Here now" in the Send tab and connect with one tap, and an accidental drop reconnects by itself.
- The relay only holds small encrypted notes for a few minutes. It cannot read them, and files and text never pass through it. It does see the network addresses of the devices that use it.
- The relay's address is fixed into the app when it is built, so the page's security policy allows that address and no other. Until an address is set, none of this appears and nothing is sent anywhere.
- Devices still need to be on the same network and have the Send tab open together. Dropbox meeting and long codes keep working as before.
- Tested with the relay code running locally against a stand-in for its storage; not yet run on Vercel.

## 0.19.0 (1 Dec 2026) Connect devices through Dropbox, with no code
- The Send tab lists your other devices when a vault that syncs with Dropbox is unlocked. Tap one to connect; no pairing code is exchanged by hand.
- Each device has a name you can change ("Office PC", "iPhone"). Devices that are not currently on the Send tab show when they were last there.
- When both devices have the same vault open, the connection is verified with the vault's key, so there are no safety words to compare. Otherwise the four words are shown as before.
- A connection that drops by accident, most often because a phone left the app for more than a few seconds, is dialled again automatically once both devices have the Send tab on screen again (up to five tries). A deliberate disconnect is announced to the other device and is not treated as a fault.
- Both devices need the same Dropbox account and app key, the app open on the Send tab at the same time, and (as before) the same network. Files and text still travel directly between the devices; Dropbox only carries the small connection notes.
- Pairing with a code is still available.
- Fixed: the tab bar showed a vertical scrollbar on some desktop browsers. Fixed: the connection record showed "\n" as text instead of line breaks.
- Tested against a simulation of Dropbox, not the real service.

## 0.18.2 (1 Dec 2026)
- When a device-to-device connection ends, the Send tab now says when and why, and keeps a short record of what the connection went through (for example the app going into the background), which can be copied.
- When one device gives up on a connection it now closes it properly, so the other device shows it as ended too instead of appearing connected.

## 0.18.1 (1 Dec 2026) Send fixes
- **Fixed:** on a phone, files or photos chosen for sending could be lost if the screen redrew while the photo picker was open, leaving the Send button greyed out. The file choosers now sit outside the redrawn area.
- Several photos with the same name (common from a phone) are all kept instead of only the first.
- A brief connection wobble no longer drops the link; it is given 45 seconds to recover. Previously a phone opening its save or photo screen right after a transfer could drop the link on one end.
- While waiting for the other device to accept, the sender sees what is needed and can cancel. A greyed-out Send button says why.
- Pairing codes can be sent through any message or email app with "Send code another way"; the safety words confirm the code was not altered.
- Files tab: "Encrypt for a person" is now "Lock with a person's key instead", appears only when a vault with keys is open, and is explained beside the passphrase option.

## 0.18.0 (1 Dec 2026) Re-key a vault
- Settings has "Re-key (move to a fresh vault)". It makes a new vault with a new underlying key, a new Secret Key and a new passphrase, and copies every note, file, saved version and the personal key into it, encrypted afresh.
- For use when the passphrase or Secret Key may have been learned by someone: changing them alone keeps the same underlying key.
- The old vault is kept, renamed "(old)", until you delete it. Dropbox sync and biometrics are set up again on the new vault, and other devices add it as a new vault.

## 0.17.0 (1 Dec 2026) Pairing safety words; Secret Key not kept on a device
- After two devices pair, both show the same four words. If they differ, a pairing code was swapped on the way and the connection should be dropped. Shown in the Send tab and at the end of a device-to-device sync.
- New per-device setting: "Do not keep the Secret Key on this device". The key is then asked for at every unlock and no copy sits in browser storage. Not combinable with biometric unlock (the "Biometrics + passphrase" mode already protects the key).

## 0.16.0 (1 Dec 2026) Fixes from a security review
- **Fixed:** a decrypted message, a Secret Key placed in the splitter, or split pieces stayed visible in the Tools tab after the vault locked. Locking now clears them.
- **Fixed:** the passphrase strength meter rated passwords like a word plus a year plus a symbol as good. Words, years, runs and repeats are now scored as guessable, and such passwords are refused.
- **Fixed:** merging a backup package into a vault already on the device accepted entries without checking them, so a doctored file could overwrite or delete notes on that device. The package is now held aside until the vault is unlocked, and every entry is verified against the vault's key first.
- **Fixed:** the photo detail remover kept data it did not recognise, including content-credentials records in PNG and WebP and an embedded preview in some JPEGs. It now keeps only what the picture needs.
- A content security policy now lets only the app's own scripts run and only allows connections to Dropbox's API.
- The clipboard is cleared on return to the app if it could not be cleared in the background.
- Files and vault headers asking for extreme key-stretching settings (more than 256 MiB) are refused instead of freezing the tab.
- Split pieces no longer reveal the length of the secret (new piece format `VNS2`; older `VNS1` pieces still rejoin).
- Needs iOS 16 or later for Argon2id vaults, because of the security policy.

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
