import { describe, expect, it } from 'vitest'
import { applyMarkdownAction, continueMarkdownList, matchMarkdownShortcut } from './markdown-edit'

describe('markdown-edit helpers', () => {
  it('toggles bold, italic, strike, and inline code cleanly', () => {
    const bolded = applyMarkdownAction('hello world', 6, 11, 'bold')!
    expect(bolded).toEqual({ text: 'hello **world**', selectionStart: 8, selectionEnd: 13 })

    const unbolded = applyMarkdownAction(
      bolded.text,
      bolded.selectionStart,
      bolded.selectionEnd,
      'bold',
    )!
    expect(unbolded).toEqual({ text: 'hello world', selectionStart: 6, selectionEnd: 11 })

    // Italic does not mistakenly unwrap bold markers.
    const boldThenItalic = applyMarkdownAction('**word**', 2, 6, 'italic')!
    expect(boldThenItalic.text).toBe('***word***')

    const emptyBold = applyMarkdownAction('abc', 3, 3, 'bold')!
    expect(emptyBold).toEqual({ text: 'abc****', selectionStart: 5, selectionEnd: 5 })

    const code = applyMarkdownAction('const x = 1', 0, 11, 'code')!
    expect(code.text).toBe('`const x = 1`')

    const strike = applyMarkdownAction('old', 0, 3, 'strike')!
    expect(strike.text).toBe('~~old~~')
  })

  it('formats links, code blocks, math, headings, quotes, and lists', () => {
    const linkFromText = applyMarkdownAction('see docs', 4, 8, 'link')!
    expect(linkFromText.text).toBe('see [docs](https://)')
    expect(linkFromText.text.slice(linkFromText.selectionStart, linkFromText.selectionEnd)).toBe(
      'https://',
    )

    const linkFromUrl = applyMarkdownAction('https://repeaty.app', 0, 19, 'link')!
    expect(linkFromUrl).toEqual({
      text: '[](https://repeaty.app)',
      selectionStart: 1,
      selectionEnd: 1,
    })

    const block = applyMarkdownAction('intro\nlet a = 1', 6, 15, 'codeblock')!
    expect(block.text).toBe('intro\n```\nlet a = 1\n```')

    const inlineMath = applyMarkdownAction('x^2', 0, 3, 'math')!
    expect(inlineMath.text).toBe('$x^2$')

    const displayMath = applyMarkdownAction('a = 1\nb = 2', 0, 11, 'math')!
    expect(displayMath.text).toBe('$$\na = 1\nb = 2\n$$')

    const ul = applyMarkdownAction('first\nsecond', 0, 12, 'ul')!
    expect(ul.text).toBe('- first\n- second')
    expect(applyMarkdownAction(ul.text, ul.selectionStart, ul.selectionEnd, 'ul')!.text).toBe(
      'first\nsecond',
    )

    const ol = applyMarkdownAction('alpha\nbeta', 0, 10, 'ol')!
    expect(ol.text).toBe('1. alpha\n2. beta')

    const heading = applyMarkdownAction('Title', 5, 5, 'heading')!
    expect(heading.text).toBe('## Title')

    const quote = applyMarkdownAction('Note', 0, 4, 'quote')!
    expect(quote.text).toBe('> Note')
  })

  it('continues Markdown lists and quotes on Enter and exits empty items', () => {
    const nextUl = continueMarkdownList('- item 1', 8, 8)!
    expect(nextUl).toEqual({ text: '- item 1\n- ', selectionStart: 11, selectionEnd: 11 })

    const exitUl = continueMarkdownList('- item 1\n- ', 11, 11)!
    expect(exitUl).toEqual({ text: '- item 1\n', selectionStart: 9, selectionEnd: 9 })

    const nextOl = continueMarkdownList('1. first', 8, 8)!
    expect(nextOl).toEqual({ text: '1. first\n2. ', selectionStart: 12, selectionEnd: 12 })

    const nextTask = continueMarkdownList('  - [x] done', 12, 12)!
    expect(nextTask.text).toBe('  - [x] done\n  - [ ] ')

    const nextQuote = continueMarkdownList('> line', 6, 6)!
    expect(nextQuote.text).toBe('> line\n> ')

    expect(continueMarkdownList('plain text', 10, 10)).toBeNull()
  })

  it('matches non-conflicting Markdown keyboard shortcuts', () => {
    expect(matchMarkdownShortcut({ ctrlKey: true, key: 'b' } as KeyboardEvent)).toBe('bold')
    expect(matchMarkdownShortcut({ metaKey: true, key: 'i' } as KeyboardEvent)).toBe('italic')
    expect(matchMarkdownShortcut({ ctrlKey: true, key: 'e' } as KeyboardEvent)).toBe('code')
    expect(matchMarkdownShortcut({ ctrlKey: true, key: 'k' } as KeyboardEvent)).toBe('link')
    expect(
      matchMarkdownShortcut({ ctrlKey: true, shiftKey: true, key: 'X' } as KeyboardEvent),
    ).toBe('strike')
    expect(
      matchMarkdownShortcut({ ctrlKey: true, shiftKey: true, key: 'M' } as KeyboardEvent),
    ).toBe('math')
    expect(matchMarkdownShortcut({ ctrlKey: true, altKey: true, key: 'c' } as KeyboardEvent)).toBe(
      'codeblock',
    )
    // Does not collide with Mod+Shift+C (editor.cloze)
    expect(
      matchMarkdownShortcut({ ctrlKey: true, shiftKey: true, key: 'C' } as KeyboardEvent),
    ).toBeNull()
    expect(
      matchMarkdownShortcut({ ctrlKey: true, key: 'b', isComposing: true } as KeyboardEvent),
    ).toBeNull()
  })
})
