/**
 * @soffits/dsh-lumigram-pgp: encrypted private chats with Lumigram users for dsh-telegram-bot.
 *
 * The plugin is one extension of the Telegram bot (`telegramTopics.extend`, dsh-telegram-bot 0.18 or later); the
 * cryptography runs in the separate `lumigram-pgp` program built from lumigram-cli/. See README.md.
 */
import z from '@deepseek-ai/schemastery'
import { createLumigramStore, createPgpCli, defaultStatePath } from './src/lumigram.js'
import { createLumigramExtension } from './src/extension.js'

export const name = 'dsh-lumigram-pgp'
export const inject = ['telegramTopics']

export const Config = z.object({
  program: z.string().default('').description('Path of the lumigram-pgp program, built from lumigram-cli/ in this package.'),
  keyFile: z.string().default('').description('Path of the bot\'s armored OpenPGP secret key. lumigram-pgp reads it itself; the key never passes through DSH.'),
  passphraseFile: z.string().default('').description('Path of a file holding the key\'s passphrase; empty for a key without one.'),
})

export async function apply(ctx, config) {
  const warn = (message) => ctx.logger?.warn?.(`[lumigram-pgp] ${message}`)
  const program = config.program.trim()
  const keyFile = config.keyFile.trim()
  if (program.length === 0 || keyFile.length === 0) {
    warn('off: set program and keyFile')
    return
  }
  const telegram = ctx.get('telegramTopics')
  if (typeof telegram?.extend !== 'function') {
    warn('off: needs dsh-telegram-bot 0.18 or later (telegramTopics.extend)')
    return
  }
  const onError = (error) => warn(error?.message ?? String(error))
  const store = createLumigramStore({ path: defaultStatePath(), onError })
  await store.load()
  const cli = createPgpCli({ program, secretKeyFile: keyFile, passphraseFile: config.passphraseFile.trim() })
  ctx.effect(() => telegram.extend(createLumigramExtension({ cli, store, onError })))
}
