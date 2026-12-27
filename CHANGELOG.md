# Changelog

## 0.1.3

- Runs on DSH 0.4 as well: `engines.dsh` now ends below 0.5.0 (it ended below 0.4.0, which made DSH 0.4 refuse the plugin). Nothing it uses changed there.

## 0.1.2

- `lumigram-pgp` is built on Lumigram's move to rPGP 0.23.1, which fixes advisories in the `rsa` and `ml-dsa` crates. Run `lumigram-cli/build.sh` again and install the new program. Keys and messages stay compatible.

## 0.1.1

- Runs on DeepSeek Harness 0.3 as well as 0.2: the supported range now ends below 0.4.0 instead of 0.3.0. Nothing else changed.

## 0.1.0

- Encrypted private chats with Lumigram users for dsh-telegram-bot 0.18 or later, moved out of dsh-telegram-bot 0.17 into a plugin of its own: the person's key message is answered with the bot's, their encrypted texts and files are opened before the session sees them (marked, with whether the signature is theirs), and while they write encrypted everything the bot sends there leaves as Lumigram's OpenPGP messages and media, or not at all. `/pgp` shows the state and the safety code and marks a key verified. Settings: `program`, `keyFile`, `passphraseFile`; state in `$DSH_HOME/lumigram-pgp/state.json`.
