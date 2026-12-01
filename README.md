# dsh-lumigram-pgp

Encrypted private chats between [Lumigram](https://github.com/Lumysia/Lumigram) users and a [DeepSeek Harness](https://www.npmjs.com/package/@deepseek-ai/dsh) Telegram bot run by [dsh-telegram-bot](https://github.com/soffits/dsh-telegram-bot).

Lumigram is a Telegram client for iOS that can encrypt a chat with OpenPGP: messages travel as ordinary Telegram messages whose text is an OpenPGP message, and files as encrypted `encrypted.pgp` documents. With this plugin the bot takes part in such a chat the way another Lumigram user would. It uses Lumigram's own OpenPGP library (its Rust crate, through the small `lumigram-pgp` program in `lumigram-cli/`), so keys, signatures, chat bindings, post-quantum subkeys and size limits are exactly the app's.

## What it protects, and what it doesn't

It keeps the content of a chat away from Telegram: Telegram's servers and anyone reading the chat there see ciphertext. They still see that the two of you talk, when, how much, that it is encrypted, the numbers on buttons, and the names of topics you type yourself.

It does not hide anything from the machine the bot runs on. The bot decrypts each message so the agent can read it, so the plain text is on the DSH host: in the session log, attachments, backups, logs, and in every request the session sends to its model provider, who reads it like any other prompt. Other plugins in the same DSH can see it too. The bot's secret key lives on that host. Use it when you trust the DSH host and the model provider but not Telegram; it is not end-to-end encryption between you and the model.

## Requirements

- DeepSeek Harness with dsh-telegram-bot 0.18 or later (this plugin is one of its extensions).
- `git` and [rustup](https://rustup.rs) on the DSH host, to build `lumigram-pgp` (the right Rust toolchain is installed on first build).
- An OpenPGP secret key for the bot (one can be made below).

## Install

1. Add the plugin to the DSH profile, from the Plugins page or with `@soffits/dsh-lumigram-pgp` in the profile's `package.json`.
2. Build `lumigram-pgp` from this repository at the tag of the version you installed, and put it somewhere on the host, for example `~/.local/bin`:

   ```bash
   git clone --depth 1 --branch v0.1.0 https://github.com/soffits/dsh-lumigram-pgp
   dsh-lumigram-pgp/lumigram-cli/build.sh ~/.local/bin
   ```

   The build fetches only Lumigram's crate, at the commit in `lumigram-cli/LUMIGRAM_COMMIT`, and builds it with the pinned toolchain and lock file, so the same commit gives the same binary. The clone can go once the program is installed.
3. A key for the bot, if it has none: this writes a new key, readable only by you, without a passphrase.

   ```bash
   printf '%s' '{"op":"generate","userId":"My bot","secretKeyOutFile":"/home/me/.config/bot-pgp/secret.asc"}' | lumigram-pgp
   ```

   An existing armored secret key works as well; put its passphrase, if it has one, alone in a file. `lumigram-pgp` reads both files itself: the key never passes through DSH, its logs or a model.
4. Configure the row in the profile patch (`cordis.patch.yml`):

   ```yaml
   - id: lumigram-pgp
     config:
       program: /home/me/.local/bin/lumigram-pgp
       keyFile: /home/me/.config/bot-pgp/secret.asc
       passphraseFile: /home/me/.config/bot-pgp/passphrase   # leave out for a key without one
   ```

   With `program` or `keyFile` empty the plugin stays off.

## How a chat works

- The person taps the lock in Lumigram in their private chat with the bot. Lumigram sends their key message (🔑 and a public key); the bot keeps the key, answers with its own key message, and notes in the topic's session that the chat is encrypted now. The first key is trusted as it comes; a later new key replaces it at once and is noted, unless the old key vouched for it (Lumigram's key rotation), which happens quietly.
- Encrypted texts and files from them are decrypted before the bot does anything else with them. The session gets the message with a first line saying how it arrived and whether the signature is theirs, for example `[🔒 encrypted (post-quantum), signature verified]`. A decrypted picture, voice note or file is attached like an ordinary one.
- While they write encrypted, everything the bot sends to that chat leaves encrypted, signed for that chat: text as one OpenPGP message, or as one encrypted file Lumigram shows as text when it is too long for one message; files and stickers as Lumigram's encrypted media. What can't be sent that way is not sent at all, never in plain text.
- When they turn the lock off, Lumigram simply writes plain again, and the bot's replies are plain from their next plain message on.

In an encrypted chat the bot shows "typing…" and then the finished answer: no growing draft, no thinking, tool or subagent cards, since each edit would be a new ciphertext. Formatting is dropped, as Lumigram drops it. Buttons show numbers, and their labels are listed in the encrypted text. A topic the bot creates there is called "🔒 Session".

## Commands

- `/pgp`: whether replies in this chat are encrypted, their key and the bot's.
- `/pgp code`: the 60-digit safety code to compare with Verify on the chat's Encryption screen in Lumigram. It proves something only if one of the two copies is read somewhere Telegram doesn't carry, such as the DSH Web UI, where the session has it too.
- `/pgp verified`: after comparing, marks their key verified and sends Lumigram the signed note that shows it.
- `/pgp key`: the bot's key message again.
- `/pgp forget`: forgets their key; replies are plain until they send it again.

Lumigram's emoji verification needs a person on the other phone, so the bot cancels it and points to the safety code.

## State

Each chat's key, the keys it replaced, whether it was verified and whether replies are encrypted are kept in `$DSH_HOME/lumigram-pgp/state.json`, written only by this plugin. Change it only with DSH stopped.

## Licence

The plugin is MIT (`LICENSE`). `lumigram-cli/` is GPL-2.0-or-later (`lumigram-cli/LICENSE`), because it is built from Lumigram's crate, which is GPL. The two meet only as separate programs: the plugin runs inside DSH and starts `lumigram-pgp` as its own process, one JSON request on stdin and one answer on stdout, so the GPL covers the program built from Lumigram's code and the plugin can stay under a licence any DSH profile can load. The npm package carries only the plugin; the program is built from this repository.

## Development

```bash
npm install
lumigram-cli/build.sh      # the end-to-end tests are skipped without it
npm test
```

The end-to-end tests run the real dsh-telegram-bot against a fake Telegram and a fake DSH (`@soffits/dsh-telegram-bot/testing`) and play a Lumigram user with the same crate: turning encryption on, encrypted texts, files, pictures and long answers both ways, the safety code and verification, a changed key, emoji verification and turning it off. `LUMIGRAM_PGP=<path>` runs them with another build of the program.

To follow a new Lumigram release, put its commit in `lumigram-cli/LUMIGRAM_COMMIT`, run `lumigram-cli/build.sh` and the tests, and install the new binary.
