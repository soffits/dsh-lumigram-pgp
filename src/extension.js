import { extname } from 'node:path'
import { MEDIA_FILE_NAME, MEDIA_MIME_TYPE, createLumigram, groupedFingerprint, imageSize, mediaDetails, sasCancelText } from './lumigram.js'
import { telegramToPlain } from './plain.js'

const CONTENT_FREE_METHODS = new Set([
  'sendChatAction', 'deleteMessage', 'deleteMessages', 'setMessageReaction', 'answerCallbackQuery',
  'pinChatMessage', 'unpinChatMessage', 'unpinAllChatMessages', 'getChat', 'getFile',
  'deleteForumTopic', 'closeForumTopic', 'reopenForumTopic',
  'editForumTopic',
])

const TARGET_FIELDS = ['chat_id', 'message_thread_id', 'direct_messages_topic_id']
const KEPT_FIELDS = [...TARGET_FIELDS, 'disable_notification', 'reply_parameters', 'reply_markup']

function pick(object, keys) {
  return Object.fromEntries(keys.filter((key) => object[key] !== undefined).map((key) => [key, object[key]]))
}

function translator(language) {
  return (en, ru) => (language === 'ru' ? ru : en)
}

export function numberButtons(markup) {
  const rows = markup?.inline_keyboard
  if (!Array.isArray(rows)) return { markup, lines: [] }
  const lines = []
  const inline = rows.map((row) => row.map((button) => {
    const label = String(button.text ?? '')
    const mark = /^✅\s*/u.exec(label)?.[0] ?? ''
    lines.push(`${lines.length + 1}. ${label.slice(mark.length)}`)
    return { ...button, text: `${mark.trim()}${mark ? ' ' : ''}${lines.length}` }
  }))
  return { markup: { ...markup, inline_keyboard: inline }, lines }
}

export function createLumigramExtension({ cli, store, onError = () => {} }) {
  let botId
  const lumigram = createLumigram({ cli, store, botId: () => botId })

  function sealedDocument(payload, data) {
    return {
      method: 'sendDocument',
      payload: { ...pick(payload, KEPT_FIELDS), disable_content_type_detection: true },
      file: { field: 'document', name: MEDIA_FILE_NAME, data, contentType: MEDIA_MIME_TYPE },
    }
  }

  async function sendPendingKey(payload, context) {
    const text = await lumigram.pendingKeyMessage(context.chatId, translator(context.language))
    if (text !== undefined) await context.send({ method: 'sendMessage', payload: { ...pick(payload, TARGET_FIELDS), text, link_preview_options: { is_disabled: true } } })
  }

  async function answerKeyMessage(seen, context) {
    const tr = translator(context.language)
    const fingerprint = groupedFingerprint(seen.entry.key?.fingerprint ?? '')
    if (seen.change === 'earlier') return
    if (seen.change === 'revoked') {
      await context.reply(tr('🔑 Your key was revoked, so my replies here are not encrypted any more.', '🔑 Твой ключ отозван, поэтому мои ответы здесь больше не шифруются.'))
      await context.note(`Lumigram: ${context.person} revoked their key ${fingerprint}; replies in this chat are plain again.`, 'Lumigram: their key was revoked')
      return
    }
    const text = await lumigram.keyMessage(context.chatId, tr)
    await context.send({ method: 'sendMessage', payload: { chat_id: context.chatId, ...context.target, text, link_preview_options: { is_disabled: true } } })
    if (seen.change === 'new') {
      await context.note(`Lumigram: ${context.person} turned on encrypted messages in this Telegram chat and my key went back to them. Their key: ${fingerprint}${seen.entry.key?.pq ? ' (post-quantum)' : ''}. Messages in this chat are now encrypted while they write encrypted; Telegram carries only ciphertext, the text still reaches this session.`, 'Lumigram: encrypted chat started')
    } else if (seen.change === 'switched') {
      await context.note(`Lumigram: ${context.person}'s key changed from ${groupedFingerprint(seen.previous?.fingerprint ?? '')} to ${fingerprint}, and the old key did not vouch for the new one. It is used from now on, as Signal does; it is no longer marked verified. /pgp code shows the new safety code to compare.`, 'Lumigram: their key changed')
    }
  }

  async function pgpCommand(args, context) {
    const tr = translator(context.language)
    const chatId = context.chatId
    const sub = String(args[0] ?? '').toLowerCase()
    if (context.chat?.type !== 'private') {
      await context.reply(tr('Encrypted messages work in private chats only.', 'Шифрование работает только в личных чатах.'))
      return
    }
    let own
    try {
      own = await lumigram.ownKey()
    } catch (error) {
      await context.reply(`🔒 ${tr('My key cannot be used', 'Мой ключ нельзя использовать')}: ${error.message}`)
      return
    }
    const sendAsIs = (text) => context.send({ method: 'sendMessage', payload: { chat_id: chatId, ...context.target, text, link_preview_options: { is_disabled: true } } })
    if (sub === 'key') {
      await sendAsIs(await lumigram.keyMessage(chatId, tr))
      return
    }
    if (sub === 'forget') {
      await lumigram.forget(chatId)
      await context.reply(tr('I forgot your key; my replies here are plain. To start again, use Send My Key Again in Lumigram (the chat\'s Encryption screen, Advanced).', 'Твой ключ забыт; мои ответы здесь без шифрования. Чтобы начать снова, нажми Send My Key Again в Lumigram (экран Encryption чата, Advanced).'))
      return
    }
    const entry = lumigram.entry(chatId)
    if (entry.key === undefined) {
      await context.reply(tr('No key from you yet. Tap the lock in Lumigram in this chat to start encrypted messages.', 'Твоего ключа ещё нет. Нажми на замок в Lumigram в этом чате, чтобы включить шифрование.'))
      return
    }
    if (sub === 'code') {
      const code = await lumigram.safetyCode(chatId)
      await context.reply(`${tr('Safety code (compare it with Verify on this chat\'s Encryption screen in Lumigram)', 'Код безопасности (сверь с Verify на экране Encryption этого чата в Lumigram)')}:\n\n${code}\n\n${tr('It proves something only if you read one of the two copies somewhere Telegram does not carry, such as the DSH Web UI, where this session has it too.', 'Он что-то доказывает, только если одну из копий прочитать там, где нет Telegram, например в DSH Web UI: в этой сессии он тоже есть.')}`)
      await context.note(`Lumigram safety code for this chat with ${context.person}: ${code}`, 'Lumigram safety code')
      return
    }
    if (sub === 'verified') {
      await lumigram.update(chatId, (e) => {
        e.verified = true
        delete e.replaced
      })
      await sendAsIs(await lumigram.verifiedNoteFromUs(chatId))
      await context.reply(tr('Marked your key verified. If it changes, I will say so.', 'Твой ключ отмечен как проверенный. Если он изменится, я скажу.'))
      return
    }
    await context.reply([
      `🔒 ${tr('Encrypted messages (Lumigram)', 'Шифрование (Lumigram)')}: ${lumigram.encrypts(chatId) ? tr('my replies here are encrypted', 'мои ответы здесь зашифрованы') : tr('my replies here are plain (your last message was)', 'мои ответы здесь без шифрования (как твоё последнее сообщение)')}`,
      `${tr('Your key', 'Твой ключ')}: ${groupedFingerprint(entry.key.fingerprint)}${entry.key.pq ? ' (post-quantum)' : ''}${entry.verified ? ` ✅ ${tr('verified', 'проверен')}` : ''}${entry.revoked ? ` ⚠️ ${tr('revoked', 'отозван')}` : ''}`,
      `${tr('My key', 'Мой ключ')}: ${groupedFingerprint(own.fingerprint)}${own.pq ? ' (post-quantum)' : ''}`,
      '',
      tr('/pgp code: safety code · /pgp verified: mark your key verified · /pgp key: my key again · /pgp forget: forget your key', '/pgp code: код безопасности · /pgp verified: отметить ключ проверенным · /pgp key: мой ключ ещё раз · /pgp forget: забыть твой ключ'),
    ].join('\n'))
  }

  async function sealTextRequest({ method, payload }, context) {
    const { markup, lines } = numberButtons(payload.reply_markup)
    const plain = telegramToPlain(payload.text, payload.parse_mode).trimEnd()
    const sealed = await lumigram.sealText(context.chatId, lines.length > 0 ? `${plain}\n\n${lines.join('\n')}` : plain)
    const kept = { ...payload, ...(markup === undefined ? {} : { reply_markup: markup }) }
    if (sealed.armored === undefined) {
      if (method === 'editMessageText') throw new Error('Bad Request: MESSAGE_TOO_LONG (an encrypted edit must fit one message)')
      await sendPendingKey(payload, context)
      return sealedDocument(kept, sealed.file)
    }
    if (method === 'sendMessage') await sendPendingKey(payload, context)
    const { text: _text, parse_mode: _mode, entities: _entities, link_preview_options: _preview, ...rest } = kept
    return { method, payload: { ...rest, text: sealed.armored, link_preview_options: { is_disabled: true } } }
  }

  async function sealSticker(payload, context) {
    const info = await context.send({ method: 'getFile', payload: { file_id: payload.sticker } })
    const data = await context.download(payload.sticker)
    const extension = extname(String(info?.file_path ?? '')).toLowerCase() || '.webp'
    const details = {
      kind: 'sticker',
      mimeType: extension === '.tgs' ? 'application/x-tgsticker' : extension === '.webm' ? 'video/webm' : 'image/webp',
      ...(imageSize(data) ?? { width: 512, height: 512 }),
    }
    const file = await lumigram.sealFile(context.chatId, { name: `sticker${extension}`, data, details })
    await sendPendingKey(payload, context)
    return sealedDocument(payload, file)
  }

  return {
    name: 'lumigram-pgp',

    async inbound(message, context) {
      if (message.chat?.type !== 'private' || context.type === 'edited_message') return undefined
      botId = context.botId
      const tr = translator(context.language)
      let seen
      try {
        seen = await lumigram.receive(message, { download: context.download })
      } catch (error) {
        onError(error)
        seen = { type: 'failed', reason: error.code ?? 'internal' }
      }
      switch (seen.type) {
        case 'message':
          return { message: seen.message, marker: seen.marker, files: seen.files }
        case 'key':
          await answerKeyMessage(seen, context)
          return null
        case 'sas':
          if (seen.kind === 'start') {
            await context.reply(sasCancelText(seen.transaction))
            await context.reply(tr('Emoji verification needs a person on the other phone. Compare the safety code instead: /pgp code', 'Проверка по эмодзи требует человека на втором телефоне. Сверь код безопасности: /pgp code'))
          }
          return null
        case 'verifiedNote':
          if (seen.valid) await context.note(`Lumigram: ${context.person} marked my key as verified.`, 'Lumigram: they verified my key')
          return null
        case 'failed':
          await context.reply(seen.key
            ? `🔑 ${tr('I could not use that key', 'Не получилось использовать этот ключ')} (${seen.reason}).`
            : `🔒 ${tr('I could not open that encrypted message', 'Не получилось открыть это зашифрованное сообщение')} (${seen.reason}).`)
          return null
        default:
          if (seen.keepMode !== true && !/^\/\w/u.test(message.text ?? '')) await lumigram.notePlain(message.chat.id)
          return undefined
      }
    },

    async outbound(request, context) {
      if (context.botId !== undefined) botId = context.botId
      if (!lumigram.encrypts(context.chatId)) return undefined
      const { method, payload, file } = request
      if (file !== undefined) {
        const { caption, parse_mode: parseMode, ...fields } = payload
        const data = await lumigram.sealFile(context.chatId, {
          name: file.name,
          data: file.data,
          details: mediaDetails(method, file),
          caption: caption === undefined ? '' : telegramToPlain(caption, parseMode),
        })
        await sendPendingKey(fields, context)
        return sealedDocument(fields, data)
      }
      if (CONTENT_FREE_METHODS.has(method)) return undefined
      if (method === 'createForumTopic') return { method, payload: { ...payload, name: `🔒 ${translator(context.language)('Session', 'Сессия')}` } }
      if (method === 'editMessageReplyMarkup') return { method, payload: { ...payload, reply_markup: numberButtons(payload.reply_markup).markup } }
      if (method === 'sendMessage' || method === 'editMessageText') return sealTextRequest(request, context)
      if (method === 'sendSticker' && typeof payload.sticker === 'string') return sealSticker(payload, context)
      throw new Error(`${method} was not sent: this chat is encrypted`)
    },

    liveDrafts(chatId) {
      return !lumigram.encrypts(chatId)
    },

    commands: [{
      command: 'pgp',
      description: { en: 'Encrypted messages (Lumigram): status, safety code', ru: 'Шифрование (Lumigram): статус, код безопасности' },
      run: pgpCommand,
    }],
  }
}
