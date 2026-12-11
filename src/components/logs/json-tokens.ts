export type JsonTokenKind = 'key' | 'string' | 'number' | 'boolean' | 'null' | 'punct' | 'plain'

export interface JsonToken {
  kind: JsonTokenKind
  text: string
}

const MAX_TOKENIZE_CHARS = 32_000
const TOKEN_PATTERN =
  /("(?:\\u[a-fA-F0-9]{4}|\\[^u]|[^\\"])*"(?:\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[{}\[\],:])/g

/**
 * Safely tokenize valid JSON text into styled spans without using innerHTML/v-html.
 * Returns null if the input is not valid JSON or exceeds the safe tokenization size budget.
 */
export function tokenizeJsonPayload(raw: string): JsonToken[] | null {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > MAX_TOKENIZE_CHARS) return null
  if (
    !(trimmed.startsWith('{') && trimmed.endsWith('}')) &&
    !(trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    return null
  }
  try {
    JSON.parse(trimmed)
  } catch {
    return null
  }

  const tokens: JsonToken[] = []
  let lastIndex = 0
  TOKEN_PATTERN.lastIndex = 0

  for (let match = TOKEN_PATTERN.exec(raw); match; match = TOKEN_PATTERN.exec(raw)) {
    const start = match.index
    if (start > lastIndex) {
      tokens.push({ kind: 'plain', text: raw.slice(lastIndex, start) })
    }
    const lexeme = match[0]
    if (lexeme.startsWith('"')) {
      if (lexeme.endsWith(':')) {
        const colonIdx = lexeme.lastIndexOf(':')
        tokens.push({ kind: 'key', text: lexeme.slice(0, colonIdx) })
        tokens.push({ kind: 'punct', text: lexeme.slice(colonIdx) })
      } else {
        tokens.push({ kind: 'string', text: lexeme })
      }
    } else if (lexeme === 'true' || lexeme === 'false') {
      tokens.push({ kind: 'boolean', text: lexeme })
    } else if (lexeme === 'null') {
      tokens.push({ kind: 'null', text: lexeme })
    } else if (/^[{}\[\],:]$/.test(lexeme)) {
      tokens.push({ kind: 'punct', text: lexeme })
    } else {
      tokens.push({ kind: 'number', text: lexeme })
    }
    lastIndex = start + lexeme.length
  }

  if (lastIndex < raw.length) {
    tokens.push({ kind: 'plain', text: raw.slice(lastIndex) })
  }
  return tokens
}
