export type DiffLineKind = 'equal' | 'add' | 'remove'

export interface DiffLine {
  kind: DiffLineKind
  oldLine?: number
  newLine?: number
  text: string
}

export interface TextDiffResult {
  lines: DiffLine[]
  added: number
  removed: number
  unchanged: number
  hasChanges: boolean
}

const MAX_LCS_CELLS = 200_000

function splitLines(text: string): string[] {
  if (!text) return []
  return text.replace(/\r\n/g, '\n').split('\n')
}

/**
 * Compute a deterministic line-by-line diff between an accepted baseline and a working file.
 * Trims shared prefix/suffix first and falls back to a linear replace block when the changed
 * middle slice exceeds the LCS memory budget so large files never stall the UI thread.
 */
export function computeLineDiff(beforeText: string, afterText: string): TextDiffResult {
  const before = splitLines(beforeText)
  const after = splitLines(afterText)

  let prefix = 0
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) {
    prefix++
  }

  let beforeEnd = before.length
  let afterEnd = after.length
  while (beforeEnd > prefix && afterEnd > prefix && before[beforeEnd - 1] === after[afterEnd - 1]) {
    beforeEnd--
    afterEnd--
  }

  const lines: DiffLine[] = []
  let added = 0
  let removed = 0
  let unchanged = 0

  for (let i = 0; i < prefix; i++) {
    lines.push({ kind: 'equal', oldLine: i + 1, newLine: i + 1, text: before[i]! })
    unchanged++
  }

  const midBefore = before.slice(prefix, beforeEnd)
  const midAfter = after.slice(prefix, afterEnd)
  const m = midBefore.length
  const n = midAfter.length

  if (m === 0) {
    for (let j = 0; j < n; j++) {
      lines.push({ kind: 'add', newLine: prefix + j + 1, text: midAfter[j]! })
      added++
    }
  } else if (n === 0) {
    for (let i = 0; i < m; i++) {
      lines.push({ kind: 'remove', oldLine: prefix + i + 1, text: midBefore[i]! })
      removed++
    }
  } else if (m * n <= MAX_LCS_CELLS) {
    const stride = n + 1
    const dp = new Uint32Array((m + 1) * stride)
    for (let i = m - 1; i >= 0; i--) {
      for (let j = n - 1; j >= 0; j--) {
        if (midBefore[i] === midAfter[j]) {
          dp[i * stride + j] = dp[(i + 1) * stride + (j + 1)]! + 1
        } else {
          const down = dp[(i + 1) * stride + j]!
          const right = dp[i * stride + (j + 1)]!
          dp[i * stride + j] = down >= right ? down : right
        }
      }
    }

    let i = 0
    let j = 0
    while (i < m && j < n) {
      if (midBefore[i] === midAfter[j]) {
        lines.push({
          kind: 'equal',
          oldLine: prefix + i + 1,
          newLine: prefix + j + 1,
          text: midBefore[i]!,
        })
        unchanged++
        i++
        j++
      } else if (dp[(i + 1) * stride + j]! >= dp[i * stride + (j + 1)]!) {
        lines.push({ kind: 'remove', oldLine: prefix + i + 1, text: midBefore[i]! })
        removed++
        i++
      } else {
        lines.push({ kind: 'add', newLine: prefix + j + 1, text: midAfter[j]! })
        added++
        j++
      }
    }
    while (i < m) {
      lines.push({ kind: 'remove', oldLine: prefix + i + 1, text: midBefore[i]! })
      removed++
      i++
    }
    while (j < n) {
      lines.push({ kind: 'add', newLine: prefix + j + 1, text: midAfter[j]! })
      added++
      j++
    }
  } else {
    for (let i = 0; i < m; i++) {
      lines.push({ kind: 'remove', oldLine: prefix + i + 1, text: midBefore[i]! })
      removed++
    }
    for (let j = 0; j < n; j++) {
      lines.push({ kind: 'add', newLine: prefix + j + 1, text: midAfter[j]! })
      added++
    }
  }

  const suffixCount = before.length - beforeEnd
  for (let k = 0; k < suffixCount; k++) {
    lines.push({
      kind: 'equal',
      oldLine: beforeEnd + k + 1,
      newLine: afterEnd + k + 1,
      text: before[beforeEnd + k]!,
    })
    unchanged++
  }

  return {
    lines,
    added,
    removed,
    unchanged,
    hasChanges: added > 0 || removed > 0,
  }
}
