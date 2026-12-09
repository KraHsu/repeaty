import { describe, expect, it } from 'vitest'
import { computeLineDiff } from './text-diff'

describe('computeLineDiff', () => {
  it('marks identical documents as unchanged', () => {
    const result = computeLineDiff('alpha\nbeta\ngamma', 'alpha\nbeta\ngamma')
    expect(result.hasChanges).toBe(false)
    expect(result.added).toBe(0)
    expect(result.removed).toBe(0)
    expect(result.unchanged).toBe(3)
    expect(result.lines.map((line) => line.kind)).toEqual(['equal', 'equal', 'equal'])
  })

  it('computes line-level additions, removals, and line numbers', () => {
    const before = 'front:\nold question\n<!-- repeaty:answer -->\nanswer'
    const after = 'front:\nnew question\nextra detail\n<!-- repeaty:answer -->\nanswer'
    const result = computeLineDiff(before, after)

    expect(result.hasChanges).toBe(true)
    expect(result.removed).toBe(1)
    expect(result.added).toBe(2)
    expect(result.unchanged).toBe(3)
    expect(result.lines).toEqual([
      { kind: 'equal', oldLine: 1, newLine: 1, text: 'front:' },
      { kind: 'remove', oldLine: 2, text: 'old question' },
      { kind: 'add', newLine: 2, text: 'new question' },
      { kind: 'add', newLine: 3, text: 'extra detail' },
      { kind: 'equal', oldLine: 3, newLine: 4, text: '<!-- repeaty:answer -->' },
      { kind: 'equal', oldLine: 4, newLine: 5, text: 'answer' },
    ])
  })

  it('handles brand-new and removed files cleanly', () => {
    const added = computeLineDiff('', 'line 1\nline 2')
    expect(added.added).toBe(2)
    expect(added.removed).toBe(0)
    expect(added.lines.every((line) => line.kind === 'add')).toBe(true)

    const removed = computeLineDiff('only line', '')
    expect(removed.removed).toBe(1)
    expect(removed.added).toBe(0)
    expect(removed.lines).toEqual([{ kind: 'remove', oldLine: 1, text: 'only line' }])
  })

  it('falls back safely when changed blocks exceed the LCS cell limit', () => {
    const before = Array.from({ length: 500 }, (_, i) => `old-${i}`).join('\n')
    const after = Array.from({ length: 500 }, (_, i) => `new-${i}`).join('\n')
    const result = computeLineDiff(before, after)
    expect(result.hasChanges).toBe(true)
    expect(result.removed).toBe(500)
    expect(result.added).toBe(500)
    expect(result.lines).toHaveLength(1000)
  })
})
