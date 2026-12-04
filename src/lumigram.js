import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, extname, join } from 'node:path'

export function defaultStatePath() {
  return join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'lumigram-pgp', 'state.json')
}

const MESSAGE_HEADER = '-----BEGIN PGP MESSAGE-----'
const MESSAGE_FOOTER = '-----END PGP MESSAGE-----'
const KEY_HEADER = '-----BEGIN PGP PUBLIC KEY BLOCK-----'
const KEY_FOOTER = '-----END PGP PUBLIC KEY BLOCK-----'
const SIGNED_HEADER = '-----BEGIN PGP SIGNED MESSAGE-----'
const SIGNATURE_FOOTER = '-----END PGP SIGNATURE-----'

export const MEDIA_FILE_NAME = 'encrypted.pgp'
export const MEDIA_MIME_TYPE = 'application/pgp-encrypted'
export const SAS_MARKER = '🔐 Lumigram verification'
export const VERIFIED_MARKER = '✅ Lumigram: key verified'

const MAX_TEXT_FILE = 64 * 1024
const MAX_DOWNLOAD = 20 * 1024 * 1024

function isBlock(text, header, footer) {
  if (typeof text !== 'string' || Buffer.byteLength(text) >= 70_000) return false
  const trimmed = text.trim()
  return trimmed.startsWith(header) && trimmed.endsWith(footer) && trimmed.split(header).length === 2
}

export function isArmoredMessage(text) {
  return isBlock(text, MESSAGE_HEADER, MESSAGE_FOOTER)
}

export function isClearsigned(text) {
  return isBlock(text, SIGNED_HEADER, SIGNATURE_FOOTER)
}

export function isKeyMessage(text) {
  return typeof text === 'string' && Buffer.byteLength(text) < 70_000 && text.includes(KEY_HEADER) && text.includes(KEY_FOOTER)
}

export function isMarkedKeyMessage(text) {
  if (typeof text !== 'string') return false
  const trimmed = text.trim()
  const start = trimmed.indexOf(KEY_HEADER)
  if (!trimmed.startsWith('🔑') || start < 0) return false
  return [...trimmed.slice(0, start)].length <= 400 && isBlock(trimmed.slice(start), KEY_HEADER, KEY_FOOTER)
}

export function keyBlock(text) {
  const start = text.indexOf(KEY_HEADER)
  if (start < 0) return undefined
  const end = text.indexOf(KEY_FOOTER, start + KEY_HEADER.length)
  if (end < 0) return undefined
  if (text.indexOf(KEY_HEADER, end) >= 0) return undefined
  return text.slice(start, end + KEY_FOOTER.length)
}

export function isPgpDocument(document) {
  if (document === null || typeof document !== 'object') return false
  const ext = extname(String(document.file_name ?? '')).toLowerCase()
  return ['.pgp', '.gpg', '.asc'].includes(ext) || document.mime_type === MEDIA_MIME_TYPE
}

export function packedPeerId(id) {
  const value = BigInt(id)
  return String(((value >> 32n) << 35n) | (value & 0xffffffffn))
}

export function chatNotation(botId, userId) {
  const [a, b] = [BigInt(packedPeerId(botId)), BigInt(packedPeerId(userId))]
  return a <= b ? `users:${a}:${b}` : `users:${b}:${a}`
}

export function groupedFingerprint(fingerprint) {
  return String(fingerprint).match(/.{1,4}/gu)?.join(' ') ?? ''
}

export function keyMessageText(fingerprint, publicKey, tr) {
  const intro = tr('🔑 My OpenPGP key for encrypted messages. Any OpenPGP app can use it.', '🔑 Мой ключ OpenPGP для зашифрованных сообщений. Подойдёт любое приложение OpenPGP.')
  return `${intro}\n${tr('Fingerprint', 'Отпечаток')}: ${groupedFingerprint(fingerprint)}\n\n${publicKey.trim()}`
}

export function parseSasMessage(text) {
  const lines = String(text).split('\n')
  if (lines.length !== 2 || lines[0] !== SAS_MARKER || Buffer.byteLength(lines[1]) >= 1024) return undefined
  let object
  try {
    object = JSON.parse(lines[1])
  } catch {
    return undefined
  }
  if (object === null || typeof object !== 'object' || typeof object.type !== 'string' || !/^[0-9a-fA-F]{32}$/u.test(object.t ?? '')) return undefined
  return { type: object.type, transaction: object.t }
}

export function sasCancelText(transaction) {
  return `${SAS_MARKER}\n${JSON.stringify({ t: transaction, type: 'cancel', v: '1' })}`
}

export function verifiedNoteText(shown, scanner) {
  return [VERIFIED_MARKER, shown, scanner].join('\n')
}

export function parseVerifiedNote(text) {
  const lines = String(text).split('\n')
  if ((lines.length !== 3 && lines.length !== 4) || lines[0] !== VERIFIED_MARKER || lines[1] === '' || lines[2] === '') return undefined
  return { shown: lines[1], scanner: lines[2], proven: lines.length === 4 }
}

export function imageSize(data) {
  if (data.length >= 24 && data.toString('latin1', 1, 4) === 'PNG') return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) }
  if (data.length >= 10 && data.toString('latin1', 0, 4) === 'GIF8') return { width: data.readUInt16LE(6), height: data.readUInt16LE(8) }
  if (data.length >= 30 && data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') {
    const chunk = data.toString('latin1', 12, 16)
    if (chunk === 'VP8X') return { width: 1 + data.readUIntLE(24, 3), height: 1 + data.readUIntLE(27, 3) }
    if (chunk === 'VP8L') {
      const bits = data.readUInt32LE(21)
      return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) }
    }
    if (chunk === 'VP8 ') return { width: data.readUInt16LE(26) & 0x3fff, height: data.readUInt16LE(28) & 0x3fff }
  }
  if (data.length >= 4 && data[0] === 0xff && data[1] === 0xd8) {
    let offset = 2
    while (offset + 9 < data.length) {
      if (data[offset] !== 0xff) return undefined
      const marker = data[offset + 1]
      const length = data.readUInt16BE(offset + 2)
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { width: data.readUInt16BE(offset + 7), height: data.readUInt16BE(offset + 5) }
      }
      offset += 2 + length
    }
  }
  return undefined
}

export function oggDuration(data) {
  const last = data.lastIndexOf(Buffer.from('OggS'))
  if (last < 0 || last + 14 > data.length) return undefined
  const granule = Number(data.readBigUInt64LE(last + 6))
  return granule > 0 ? granule / 48_000 : undefined
}

const MIME_BY_EXTENSION = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.flac': 'audio/flac', '.wav': 'audio/wav',
  '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.opus': 'audio/ogg',
  '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska',
  '.pdf': 'application/pdf', '.txt': 'text/plain', '.md': 'text/markdown', '.json': 'application/json',
  '.zip': 'application/zip', '.csv': 'text/csv', '.html': 'text/html',
  '.tgs': 'application/x-tgsticker',
}

export function mediaDetails(method, file) {
  const mimeType = MIME_BY_EXTENSION[extname(file.name).toLowerCase()] ?? 'application/octet-stream'
  const size = () => imageSize(file.data) ?? {}
  switch (method) {
    case 'sendPhoto': return { kind: 'photo', mimeType, ...size() }
    case 'sendAnimation': return { kind: 'gif', mimeType: 'image/gif', ...size() }
    case 'sendVoice': {
      const duration = oggDuration(file.data)
      return { kind: 'voice', mimeType: 'audio/ogg', ...(duration === undefined ? {} : { duration }) }
    }
    case 'sendAudio': return { kind: 'audio', mimeType: mimeType.startsWith('audio/') ? mimeType : 'audio/mpeg' }
    default: return { kind: 'file', mimeType }
  }
}

export class PgpError extends Error {
  constructor(code, detail) {
    super(`${code}${detail ? `: ${detail}` : ''}`)
    this.code = code
  }
}

export function createPgpCli({ program, secretKeyFile, passphraseFile, timeoutMs = 60_000 }) {
  return {
    request(op, fields = {}, { own = false } = {}) {
      const body = JSON.stringify({
        op,
        ...fields,
        ...(own ? { secretKeyFile, ...(passphraseFile ? { passphraseFile } : {}) } : {}),
      })
      return new Promise((resolve, reject) => {
        const child = spawn(program, [], { stdio: ['pipe', 'pipe', 'ignore'] })
        const chunks = []
        const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs)
        child.on('error', (error) => {
          clearTimeout(timer)
          reject(new PgpError('unavailable', error.message))
        })
        child.stdout.on('data', (chunk) => chunks.push(chunk))
        child.on('close', (status) => {
          clearTimeout(timer)
          let answer
          try {
            answer = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          } catch {
            reject(new PgpError('unavailable', `lumigram-pgp exited with ${status}`))
            return
          }
          if (answer?.ok !== undefined) resolve(answer.ok)
          else reject(new PgpError(answer?.error?.code ?? 'internal', answer?.error?.detail ?? ''))
        })
        child.stdin.on('error', () => {})
        child.stdin.end(body)
      })
    },
  }
}

export function createLumigramStore({ path = defaultStatePath(), onError = () => {} } = {}) {
  let data
  let writing = Promise.resolve()
  return {
    async load() {
      try {
        const parsed = JSON.parse(await readFile(path, 'utf8'))
        data = parsed !== null && typeof parsed === 'object' && parsed.chats !== null && typeof parsed.chats === 'object' ? parsed : undefined
      } catch {
        data = undefined
      }
      data ??= { version: 1, chats: {} }
    },
    get(chatId) {
      return data?.chats[String(chatId)] ?? {}
    },
    has(chatId) {
      return data?.chats[String(chatId)] !== undefined
    },
    async update(chatId, change) {
      data ??= { version: 1, chats: {} }
      const entry = { ...(data.chats[String(chatId)] ?? {}) }
      const result = change(entry)
      if (Object.keys(entry).length === 0) delete data.chats[String(chatId)]
      else data.chats[String(chatId)] = entry
      const snapshot = JSON.stringify(data, null, 2)
      writing = writing.then(async () => {
        await mkdir(dirname(path), { recursive: true, mode: 0o700 })
        const temporary = `${path}.${randomUUID()}.tmp`
        await writeFile(temporary, snapshot, { mode: 0o600 })
        await rename(temporary, path)
      }).catch(onError)
      await writing
      return result
    },
  }
}

function isNewer(incoming, key) {
  if (!Number.isSafeInteger(key?.messageId)) return true
  if (incoming.messageId > key.messageId) return true
  return typeof incoming.date === 'number' && typeof key.date === 'number' && incoming.date > key.date
}

export function receiveKey(entry, incoming, { vouched = false, merged } = {}) {
  const current = entry.key
  if (current === undefined) {
    entry.key = incoming
    return 'new'
  }
  if (current.fingerprint === incoming.fingerprint) {
    const key = { ...current, publicKey: merged ?? current.publicKey }
    if (isNewer(incoming, current)) Object.assign(key, { messageId: incoming.messageId, date: incoming.date ?? current.date })
    entry.key = key
    return 'same'
  }
  if ((entry.retired ?? []).some((key) => key.fingerprint === incoming.fingerprint) || !isNewer(incoming, current)) return 'earlier'
  entry.retired = [...(entry.retired ?? []).filter((key) => key.fingerprint !== current.fingerprint), current]
  entry.key = incoming
  if (vouched) {
    entry.vouchedFrom = current.fingerprint
    return 'vouched'
  }
  entry.replaced = current.fingerprint
  delete entry.vouchedFrom
  entry.verified = false
  return 'switched'
}

export function createLumigram({ cli, store, botId, tempDir = tmpdir() }) {
  let own
  let names

  async function ownKey() {
    if (own !== undefined) return own
    const status = await cli.request('ownKeyStatus', {}, { own: true })
    if (status.problem !== null && status.problem !== undefined) throw new PgpError(status.problem, 'our key cannot be used')
    const shared = await cli.request('shareKey', {}, { own: true })
    own = {
      fingerprint: status.key.fingerprint,
      pq: status.key.pq === true,
      publicKey: shared.publicKey,
      version: status.key.fingerprint + (status.key.pq === true ? '+pq' : ''),
    }
    return own
  }

  async function notationNames() {
    names ??= await cli.request('notations')
    return names
  }

  function notation(chatId) {
    return chatNotation(botId(), chatId)
  }

  function senderKeys(entry) {
    return [entry.key, ...(entry.retired ?? [])].filter(Boolean).map((key) => key.publicKey)
  }

  function signatureNote(signature, entry) {
    const theirs = (fingerprint) => [entry.key, ...(entry.retired ?? [])].some((key) => key?.fingerprint === fingerprint)
    switch (signature?.status) {
      case 'verified': return theirs(signature.fingerprint) ? 'signature verified' : '⚠️ signed by a key that is not theirs'
      case 'readdressed': return '⚠️ signed by them for another chat or person, then re-sent here'
      case 'unsigned': return '⚠️ not signed'
      case 'unknownSigner': return '⚠️ signed by an unknown key'
      default: return '⚠️ bad signature'
    }
  }

  function marker(result, entry) {
    return `[🔒 encrypted${result.quantumSafe === true ? ' (post-quantum)' : ''}, ${signatureNote(result.signature, entry)}]`
  }

  async function withTemp(task) {
    const directory = await mkdtemp(join(tempDir, 'dsh-lumigram-'))
    try {
      return await task(directory)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }

  async function openFile(chatId, bytes, senders) {
    return withTemp(async (directory) => {
      const input = join(directory, 'in.pgp')
      const output = join(directory, 'out')
      await writeFile(input, bytes, { mode: 0o600 })
      const maxOutput = Math.min(Math.max(bytes.length * 4, 1 << 20), 200 << 20)
      const result = await cli.request('decryptFile', { input, output, senders, chat: notation(chatId), maxOutput }, { own: true })
      const data = await readFile(output)
      const notes = Object.fromEntries((result.notations ?? []).map((n) => [n.name, n.value]))
      const named = await notationNames()
      let details
      try {
        details = JSON.parse(notes[named.media] ?? 'null')
      } catch {
        details = null
      }
      const name = String(notes[named.fileName] ?? result.fileName ?? 'file').split(/[\\/]/u).pop().replace(/[\r\n]/gu, '').slice(0, 200) || 'file'
      return { data, name, details: details ?? { kind: 'file' }, caption: notes[named.caption] ?? '', result }
    })
  }

  function standIn(opened) {
    const id = `lumigram:${randomUUID()}`
    const mimeType = typeof opened.details.mimeType === 'string' ? opened.details.mimeType : 'application/octet-stream'
    return { fields: standInFields(opened, id, mimeType), files: { [id]: opened.data } }
  }

  function standInFields(opened, id, mimeType) {
    const base = { file_id: id, file_unique_id: id, file_size: opened.data.length }
    const duration = Number.isFinite(opened.details.duration) ? Math.round(opened.details.duration) : undefined
    switch (opened.details.kind) {
      case 'photo': if (mimeType === 'image/jpeg') return { photo: [{ ...base, width: opened.details.width ?? 0, height: opened.details.height ?? 0 }] }
        return { document: { ...base, file_name: opened.name, mime_type: mimeType } }
      case 'voice': return { voice: { ...base, mime_type: mimeType, ...(duration === undefined ? {} : { duration }) } }
      case 'round': return { video_note: { ...base, length: 0, duration: duration ?? 0 } }
      case 'audio': return { audio: { ...base, mime_type: mimeType, file_name: opened.name, duration: duration ?? 0 } }
      default: return { document: { ...base, file_name: opened.name, mime_type: mimeType } }
    }
  }

  function kindNote(details) {
    if (details.kind === 'sticker') return ` sticker${details.emoji ? ` ${details.emoji}` : ''}`
    return ['photo', 'voice', 'round', 'audio', 'gif', 'video'].includes(details.kind) ? ` ${details.kind === 'round' ? 'round video' : details.kind}` : ' file'
  }

  return {
    encrypts(chatId) {
      const entry = store.get(chatId)
      return entry.mode === 'encrypted' && entry.key !== undefined && entry.revoked !== true
    },

    ownKey,

    async notePlain(chatId) {
      if (store.get(chatId).mode !== 'encrypted') return false
      await store.update(chatId, (entry) => { entry.mode = 'plain' })
      return true
    },

    async forget(chatId) {
      await store.update(chatId, (entry) => {
        for (const key of Object.keys(entry)) delete entry[key]
      })
    },

    async keyMessage(chatId, tr) {
      const key = await ownKey()
      await store.update(chatId, (entry) => { entry.sentOwnKey = key.version })
      return keyMessageText(key.fingerprint, key.publicKey, tr)
    },

    async pendingKeyMessage(chatId, tr) {
      const key = await ownKey()
      if (store.get(chatId).sentOwnKey === key.version) return undefined
      return this.keyMessage(chatId, tr)
    },

    async receive(message, { download }) {
      const chatId = message.chat.id
      const text = typeof message.text === 'string' ? message.text : undefined
      const forwarded = message.forward_origin !== undefined || message.forward_date !== undefined || message.via_bot !== undefined
      if (text !== undefined && isMarkedKeyMessage(text) && !forwarded && message.from?.id === chatId) {
        return this.receiveKeyMessage(message, text)
      }
      const entry = store.get(chatId)
      if (text !== undefined && isArmoredMessage(text)) {
        let result
        try {
          result = await cli.request('decrypt', { message: text, senders: senderKeys(entry), chat: notation(chatId) }, { own: true })
        } catch (error) {
          return { type: 'failed', reason: error.code ?? 'internal' }
        }
        if (entry.key !== undefined && !forwarded) await store.update(chatId, (e) => { e.mode = 'encrypted' })
        const sas = parseSasMessage(result.text)
        if (sas !== undefined) return { type: 'sas', transaction: sas.transaction, kind: sas.type }
        const note = isClearsigned(result.text) ? await this.verifiedNote(chatId, result.text) : undefined
        if (note !== undefined) return note
        return { type: 'message', message: { ...message, text: result.text, entities: undefined, ...(await this.openReply(message, entry)) }, marker: marker(result, entry) }
      }
      if (text !== undefined && isClearsigned(text)) {
        const note = await this.verifiedNote(chatId, text)
        if (note !== undefined) return note
        return { type: 'plain', keepMode: true }
      }
      if (text !== undefined && isKeyMessage(text)) return { type: 'plain', keepMode: true }
      if (isPgpDocument(message.document)) {
        const size = message.document.file_size
        if (typeof size === 'number' && size > MAX_DOWNLOAD) return { type: 'failed', reason: 'tooLarge' }
        let opened
        try {
          opened = await openFile(chatId, await download(message.document.file_id), senderKeys(entry))
        } catch (error) {
          return { type: 'failed', reason: error.code ?? 'internal' }
        }
        if (entry.key !== undefined && !forwarded) await store.update(chatId, (e) => { e.mode = 'encrypted' })
        const line = marker(opened.result, entry)
        const { document: _document, caption: _caption, caption_entities: _entities, ...rest } = message
        const reply = await this.openReply(message, entry)
        if (opened.details.kind === 'text' && opened.data.length <= MAX_TEXT_FILE) {
          return { type: 'message', message: { ...rest, ...reply, text: opened.data.toString('utf8') }, marker: line }
        }
        const caption = opened.caption.length > 0 ? { caption: opened.caption } : {}
        const { fields, files } = standIn(opened)
        return { type: 'message', message: { ...rest, ...reply, ...caption, ...fields }, marker: `${line.slice(0, -1)},${kindNote(opened.details)}]`, files }
      }
      return { type: 'plain' }
    },

    async openReply(message, entry) {
      const target = message.reply_to_message
      if (target === undefined || target === null) return {}
      const own = await ownKey().catch(() => undefined)
      const senders = [...senderKeys(entry), ...(own === undefined ? [] : [own.publicKey])]
      if (isArmoredMessage(target.text)) {
        try {
          const result = await cli.request('decrypt', { message: target.text, senders, chat: notation(message.chat.id) }, { own: true })
          return { reply_to_message: { ...target, text: result.text, entities: undefined }, quote: undefined }
        } catch {
          return {}
        }
      }
      if (isPgpDocument(target.document) && (target.document.file_size ?? 0) <= MAX_DOWNLOAD) return { reply_to_message: { ...target, document: undefined, text: target.caption ?? '' } }
      return {}
    },

    async receiveKeyMessage(message, text) {
      const chatId = message.chat.id
      let info
      try {
        info = await cli.request('inspectPublic', { armored: keyBlock(text) })
      } catch (error) {
        const stored = store.get(chatId).key
        if (error.code === 'revoked' && stored !== undefined) {
          const merged = await cli.request('mergePublic', { stored: stored.publicKey, incoming: keyBlock(text) }).catch(() => undefined)
          if (merged !== undefined) {
            await store.update(chatId, (entry) => {
              entry.key = { ...entry.key, publicKey: merged.publicKey }
              entry.revoked = true
              entry.mode = 'plain'
            })
            return { type: 'key', change: 'revoked', entry: store.get(chatId) }
          }
        }
        return { type: 'failed', reason: error.code ?? 'internal', key: true }
      }
      const before = store.get(chatId)
      const current = before.key
      let vouched = false
      let merged
      if (current !== undefined && current.fingerprint === info.fingerprint && current.publicKey !== info.publicKey) {
        merged = (await cli.request('mergePublic', { stored: current.publicKey, incoming: info.publicKey }).catch(() => undefined))?.publicKey
      } else if (current !== undefined && current.fingerprint !== info.fingerprint) {
        vouched = ((await cli.request('certifiedBy', { armored: keyBlock(text), certifiers: [current.publicKey] }).catch(() => ({ fingerprints: [] }))).fingerprints ?? []).length > 0
      }
      const incoming = { fingerprint: info.fingerprint, publicKey: info.publicKey, messageId: message.message_id, date: Math.min(message.date ?? 0, Math.floor(Date.now() / 1000)), pq: info.pq === true }
      const change = await store.update(chatId, (entry) => {
        const outcome = receiveKey(entry, incoming, { vouched, merged })
        if (outcome !== 'earlier') {
          entry.mode = 'encrypted'
          delete entry.revoked
          entry.name = [message.from?.first_name, message.from?.last_name].filter(Boolean).join(' ') || entry.name
        }
        return outcome
      })
      return { type: 'key', change, entry: store.get(chatId), previous: current }
    },

    async verifiedNote(chatId, signed) {
      const entry = store.get(chatId)
      if (entry.key === undefined) return undefined
      let checked
      try {
        checked = await cli.request('verifyClearsigned', { text: signed, senders: senderKeys(entry) })
      } catch {
        return undefined
      }
      const note = parseVerifiedNote(checked.text)
      if (note === undefined) return undefined
      const key = await ownKey()
      const valid = checked.signature?.status === 'verified' && checked.signature.fingerprint === entry.key.fingerprint
      return { type: 'verifiedNote', note, valid: valid && note.shown === key.fingerprint && note.scanner === entry.key.fingerprint }
    },

    async sealText(chatId, text) {
      const entry = store.get(chatId)
      try {
        const sealed = await cli.request('encrypt', { text, recipients: [entry.key.publicKey], chat: notation(chatId) }, { own: true })
        return { armored: sealed.message }
      } catch (error) {
        if (error.code !== 'tooLarge') throw error
      }
      return { file: await this.sealFile(chatId, { name: 'message.txt', data: Buffer.from(text, 'utf8'), details: { kind: 'text', mimeType: 'text/plain' } }) }
    },

    async sealFile(chatId, { name, data, details, caption = '' }) {
      const entry = store.get(chatId)
      const named = await notationNames()
      const notations = [
        { name: named.media, value: JSON.stringify(details) },
        { name: named.fileName, value: name },
        ...(caption.length > 0 ? [{ name: named.caption, value: caption }] : []),
        { name: named.chat, value: notation(chatId) },
      ]
      return withTemp(async (directory) => {
        const input = join(directory, 'in')
        const output = join(directory, 'out.pgp')
        await writeFile(input, data, { mode: 0o600 })
        await cli.request('encryptFile', { input, output, recipients: [entry.key.publicKey], notations }, { own: true })
        return readFile(output)
      })
    },

    async verifiedNoteFromUs(chatId) {
      const entry = store.get(chatId)
      const key = await ownKey()
      return (await cli.request('clearsign', { text: verifiedNoteText(entry.key.fingerprint, key.fingerprint) }, { own: true })).armored
    },

    async safetyCode(chatId) {
      const entry = store.get(chatId)
      if (entry.key === undefined) return undefined
      const key = await ownKey()
      return (await cli.request('safetyCode', { a: entry.key.fingerprint, b: key.fingerprint })).code
    },

    entry: (chatId) => store.get(chatId),
    update: (chatId, change) => store.update(chatId, change),
    hasChat: (chatId) => store.has(chatId),
  }
}
