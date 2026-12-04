# Maintainer notes

A DeepSeek Harness host plugin that is one extension of dsh-telegram-bot (`telegramTopics.extend`, see that README's "Extensions"). No tools, no client part. Users read `README.md`; this file is for whoever changes the code.

## Layout

- `index.js`: the plugin row. Config, the store, and the extension added to the bot.
- `src/lumigram.js`: what Lumigram's Swift code adds around its crate (key messages, `users:<min>:<max>` chat names over Telegram's packed peer ids, media notations, verification notes), the per-chat state and the `lumigram-pgp` runner. Knows nothing of the bot.
- `src/extension.js`: the bot extension: opening incoming messages, sealing or refusing outgoing calls, live drafts, `/pgp`.
- `src/plain.js`: Telegram MarkdownV2 and HTML back to the text they show.
- `lumigram-cli/`: `lumigram-pgp`, Lumigram's crate at the commit in `LUMIGRAM_COMMIT` as a command (JSON on stdin, the app's C ABI requests, secret keys only by path). GPL-2.0-or-later, built by `build.sh`.

## Rules for changes

- Nothing leaves an encrypted chat in plain: a Bot API method the outbound transform doesn't know is refused, and `CONTENT_FREE_METHODS` lists only calls that carry no words.
- Wire formats follow Lumigram's code at the pinned commit; names Lumigram defines come from its crate (`notations`), not copies here.
- The bot side stays generic: anything Lumigram-specific belongs here, not in dsh-telegram-bot.
- No comments in code. Names and structure explain it; keep one only when the code cannot be understood without it, or a file header must carry it (licence, tool directive, shebang). Never add a comment that restates a line, narrates a change or describes the setup.

## Checks

- `npm run check` and `npm test`. The end-to-end tests need `lumigram-cli/build.sh` to have run (CI builds it).

## Git

- Conventional Commits, one-line subjects. Squash merges; PR titles are Conventional Commit subjects (CI checks them).
- Versions follow semver from the commit types since the last tag: below 1.0, `feat` or a breaking change is a minor bump, `fix`/`perf` a patch. `.github/scripts/release-bump-check.py` runs on every tag.
- Releases: bump the version and `CHANGELOG.md`, merge, then push the tag `vX.Y.Z`; `.github/workflows/publish.yml` publishes to npm by trusted publishing (OIDC, no stored token; the package's trusted publisher names this repo and `publish.yml`) and creates the GitHub release. Don't publish by hand.
