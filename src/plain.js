/**
 * The text a Telegram message shows, from what a bot sends: Lumigram drops formatting in encrypted chats, so the
 * bot's MarkdownV2 or HTML is turned back into the plain text it stands for before it is encrypted.
 */

const HTML_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

function unescapeHtml(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/giu, (match, name) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10)
      return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : match
    }
    return HTML_ENTITIES[name.toLowerCase()] ?? match
  })
}

/** Telegram HTML as the plain text it shows, links written out. */
export function htmlToPlain(html) {
  const linked = html.replace(/<a\s+href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/giu, (_, href, inner) => {
    const url = unescapeHtml(href)
    const label = unescapeHtml(inner.replace(/<[^>]*>/gu, ''))
    return label === url || url.startsWith('tg://') || url.length === 0 ? `<x>${inner}</x>` : `<x>${inner}</x> (${url.replace(/[<>&]/gu, (c) => `&#${c.charCodeAt(0)};`)})`
  })
  return unescapeHtml(linked.replace(/<[^>]*>/gu, ''))
}

/** Telegram MarkdownV2 as the plain text it shows: markers dropped, escapes removed, links written out. */
export function markdownV2ToPlain(text) {
  let out = ''
  let i = 0
  const unescapeCode = (s) => s.replace(/\\([`\\])/gu, '$1')
  while (i < text.length) {
    const c = text[i]
    if (c === '\\' && i + 1 < text.length) {
      out += text[i + 1]
      i += 2
      continue
    }
    if (text.startsWith('```', i)) {
      const close = text.indexOf('```', i + 3)
      if (close < 0) {
        out += text.slice(i)
        break
      }
      let body = text.slice(i + 3, close)
      const newline = body.indexOf('\n')
      // The first line names the language when the code starts on the next one.
      if (newline >= 0 && /^[\w+#.-]*$/u.test(body.slice(0, newline))) body = body.slice(newline + 1)
      out += unescapeCode(body).replace(/\n$/u, '')
      i = close + 3
      continue
    }
    if (c === '`') {
      const close = text.indexOf('`', i + 1)
      if (close > i) {
        out += unescapeCode(text.slice(i + 1, close))
        i = close + 1
        continue
      }
    }
    if (c === '[' || (c === '!' && text[i + 1] === '[')) {
      const open = c === '!' ? i + 1 : i
      const link = /^\[((?:\\.|[^\]\\])*)\]\(((?:\\.|[^)\\])*)\)/u.exec(text.slice(open))
      if (link !== null) {
        const label = markdownV2ToPlain(link[1])
        const url = link[2].replace(/\\(.)/gu, '$1')
        out += label === url || url.startsWith('tg://') ? label : `${label} (${url})`
        i = open + link[0].length
        continue
      }
    }
    if (c === '*' || c === '_' || c === '~' || c === '|') {
      i += 1
      continue
    }
    out += c
    i += 1
  }
  return out
}

/**
 * @param text - message text as sent.
 * @param parseMode - `MarkdownV2`, `HTML`, or undefined for plain text.
 */
export function telegramToPlain(text, parseMode) {
  const value = String(text ?? '')
  if (parseMode === 'HTML') return htmlToPlain(value)
  if (parseMode === 'MarkdownV2') return markdownV2ToPlain(value)
  return value
}
