export type MarkdownFormatAction =
  | 'bold'
  | 'italic'
  | 'strike'
  | 'code'
  | 'codeblock'
  | 'math'
  | 'link'
  | 'heading'
  | 'quote'
  | 'ul'
  | 'ol'

export interface MarkdownEditResult {
  text: string
  selectionStart: number
  selectionEnd: number
}

const URL_PATTERN = /^https?:\/\/\S+$/i

function toggleWrap(
  text: string,
  start: number,
  end: number,
  open: string,
  close: string = open,
): MarkdownEditResult {
  const selected = text.slice(start, end)
  const before = text.slice(0, start)
  const after = text.slice(end)

  // Unwrap if markers sit immediately outside the current selection (skip when `*` is part of `**`).
  const isSingleStar = open === '*' && close === '*'
  const outerMatches =
    before.endsWith(open) &&
    after.startsWith(close) &&
    (!isSingleStar || !(before.endsWith('**') && after.startsWith('**')))
  if (outerMatches) {
    const nextBefore = before.slice(0, before.length - open.length)
    const nextAfter = after.slice(close.length)
    return {
      text: nextBefore + selected + nextAfter,
      selectionStart: start - open.length,
      selectionEnd: end - open.length,
    }
  }

  // Unwrap if the selection itself includes matching markers.
  const innerMatches =
    selected.length >= open.length + close.length &&
    selected.startsWith(open) &&
    selected.endsWith(close) &&
    (!isSingleStar || !(selected.startsWith('**') && selected.endsWith('**')))
  if (innerMatches) {
    const inner = selected.slice(open.length, selected.length - close.length)
    return {
      text: before + inner + after,
      selectionStart: start,
      selectionEnd: start + inner.length,
    }
  }

  // Wrap selection (or insert empty marker pair with cursor centered inside).
  const wrapped = open + selected + close
  return {
    text: before + wrapped + after,
    selectionStart: start + open.length,
    selectionEnd: end + open.length,
  }
}

function toggleLinePrefix(
  text: string,
  start: number,
  end: number,
  kind: 'heading' | 'quote' | 'ul' | 'ol',
): MarkdownEditResult {
  const lineStart = text.lastIndexOf('\n', Math.max(0, start - 1)) + 1
  const endBreak = text.indexOf('\n', end)
  const lineEnd = endBreak === -1 ? text.length : endBreak
  const block = text.slice(lineStart, lineEnd)
  const lines = block.split('\n')

  const matcher =
    kind === 'heading'
      ? /^##\s+/
      : kind === 'quote'
        ? /^>\s?/
        : kind === 'ul'
          ? /^[-*+]\s+/
          : /^\d+\.\s+/

  const nonEmpty = lines.filter((line) => line.trim().length > 0)
  const allMatched = (nonEmpty.length ? nonEmpty : lines).every((line) => matcher.test(line))

  let number = 1
  const transformed = lines.map((line) => {
    if (allMatched) return line.replace(matcher, '')
    if (kind === 'heading') return `## ${line.replace(/^#{1,6}\s+/, '')}`
    if (kind === 'quote') return `> ${line}`
    if (kind === 'ul') return `- ${line}`
    return `${number++}. ${line}`
  })

  const replacement = transformed.join('\n')
  const nextText = text.slice(0, lineStart) + replacement + text.slice(lineEnd)

  if (start === end) {
    const delta = replacement.length - block.length
    const nextCursor = Math.max(lineStart, start + delta)
    return { text: nextText, selectionStart: nextCursor, selectionEnd: nextCursor }
  }
  return {
    text: nextText,
    selectionStart: lineStart,
    selectionEnd: lineStart + replacement.length,
  }
}

function applyCodeBlock(text: string, start: number, end: number): MarkdownEditResult {
  const selected = text.slice(start, end)
  const before = text.slice(0, start)
  const after = text.slice(end)
  const leadingBreak = before.length > 0 && !before.endsWith('\n') ? '\n' : ''
  const trailingBreak = after.length > 0 && !after.startsWith('\n') ? '\n' : ''
  const prefix = `${leadingBreak}\`\`\`\n`
  const suffix = `\n\`\`\`${trailingBreak}`
  const nextText = before + prefix + selected + suffix + after
  const contentStart = start + prefix.length
  return {
    text: nextText,
    selectionStart: contentStart,
    selectionEnd: contentStart + selected.length,
  }
}

function applyMath(text: string, start: number, end: number): MarkdownEditResult {
  const selected = text.slice(start, end)
  if (selected.includes('\n')) {
    return toggleWrap(text, start, end, '$$\n', '\n$$')
  }
  return toggleWrap(text, start, end, '$', '$')
}

function applyLink(text: string, start: number, end: number): MarkdownEditResult {
  const selected = text.slice(start, end)
  const before = text.slice(0, start)
  const after = text.slice(end)

  if (URL_PATTERN.test(selected.trim())) {
    const url = selected.trim()
    const replacement = `[](${url})`
    return {
      text: before + replacement + after,
      selectionStart: start + 1,
      selectionEnd: start + 1,
    }
  }

  if (selected.length > 0) {
    const placeholder = 'https://'
    const replacement = `[${selected}](${placeholder})`
    const urlStart = start + selected.length + 3
    return {
      text: before + replacement + after,
      selectionStart: urlStart,
      selectionEnd: urlStart + placeholder.length,
    }
  }

  const replacement = '[](https://)'
  return {
    text: before + replacement + after,
    selectionStart: start + 1,
    selectionEnd: start + 1,
  }
}

export function applyMarkdownAction(
  text: string,
  start: number,
  end: number,
  action: MarkdownFormatAction,
  maxLength = 10000,
): MarkdownEditResult | null {
  let result: MarkdownEditResult
  switch (action) {
    case 'bold':
      result = toggleWrap(text, start, end, '**')
      break
    case 'italic':
      result = toggleWrap(text, start, end, '*')
      break
    case 'strike':
      result = toggleWrap(text, start, end, '~~')
      break
    case 'code':
      result = toggleWrap(text, start, end, '`')
      break
    case 'codeblock':
      result = applyCodeBlock(text, start, end)
      break
    case 'math':
      result = applyMath(text, start, end)
      break
    case 'link':
      result = applyLink(text, start, end)
      break
    case 'heading':
    case 'quote':
    case 'ul':
    case 'ol':
      result = toggleLinePrefix(text, start, end, action)
      break
  }
  if (result.text.length > maxLength) return null
  return result
}

/**
 * Continues unordered/ordered/task lists and blockquotes on Enter, or clears
 * the prefix cleanly when pressing Enter on an empty list/quote item.
 */
export function continueMarkdownList(
  text: string,
  start: number,
  end: number,
  maxLength = 10000,
): MarkdownEditResult | null {
  if (start !== end) return null
  const lineStart = text.lastIndexOf('\n', Math.max(0, start - 1)) + 1
  const beforeCursor = text.slice(lineStart, start)
  const restOfLineEnd = text.indexOf('\n', start)
  const afterCursorOnLine = text.slice(start, restOfLineEnd === -1 ? text.length : restOfLineEnd)

  const patterns: Array<{
    regex: RegExp
    nextPrefix: (match: RegExpMatchArray) => string
  }> = [
    {
      regex: /^(\s*)([-*+])\s+\[[ xX]\]\s(.*)$/,
      nextPrefix: (m) => `${m[1]}${m[2]} [ ] `,
    },
    {
      regex: /^(\s*)(\d+)\.\s(.*)$/,
      nextPrefix: (m) => `${m[1]}${Number(m[2]) + 1}. `,
    },
    {
      regex: /^(\s*)([-*+])\s(.*)$/,
      nextPrefix: (m) => `${m[1]}${m[2]} `,
    },
    {
      regex: /^(\s*>\s?)(.*)$/,
      nextPrefix: (m) => `${m[1]}`,
    },
  ]

  for (const { regex, nextPrefix } of patterns) {
    const match = beforeCursor.match(regex)
    if (!match) continue
    const body = match[match.length - 1] ?? ''
    if (!body.trim() && !afterCursorOnLine.trim()) {
      // Pressing Enter on an empty item exits the list cleanly.
      const nextText = text.slice(0, lineStart) + text.slice(start)
      return { text: nextText, selectionStart: lineStart, selectionEnd: lineStart }
    }
    const insertion = `\n${nextPrefix(match)}`
    const nextText = text.slice(0, start) + insertion + text.slice(end)
    if (nextText.length > maxLength) return null
    const nextCursor = start + insertion.length
    return { text: nextText, selectionStart: nextCursor, selectionEnd: nextCursor }
  }
  return null
}

export function matchMarkdownShortcut(event: KeyboardEvent): MarkdownFormatAction | null {
  if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return null
  const mod = event.ctrlKey || event.metaKey
  if (!mod) return null
  const key = event.key.toLowerCase()
  if (!event.shiftKey && !event.altKey) {
    if (key === 'b') return 'bold'
    if (key === 'i') return 'italic'
    if (key === 'e') return 'code'
    if (key === 'k') return 'link'
  }
  if (event.shiftKey && !event.altKey) {
    if (key === 'x') return 'strike'
    if (key === 'm') return 'math'
    if (key === 'h') return 'heading'
    if (key === '7' || event.code === 'Digit7') return 'ol'
    if (key === '8' || event.code === 'Digit8') return 'ul'
    if (key === '9' || event.code === 'Digit9') return 'quote'
  }
  if (event.altKey && !event.shiftKey && key === 'c') {
    return 'codeblock'
  }
  return null
}
