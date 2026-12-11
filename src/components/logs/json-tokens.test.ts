import { describe, expect, it } from 'vitest'
import { tokenizeJsonPayload } from './json-tokens'

describe('tokenizeJsonPayload', () => {
  it('tokenizes JSON objects into keys, strings, numbers, booleans, null, and punctuation', () => {
    const raw = '{\n  "status": 429,\n  "ok": false,\n  "detail": "rate limit",\n  "next": null\n}'
    const tokens = tokenizeJsonPayload(raw)
    expect(tokens).not.toBeNull()
    expect(tokens!.map((t) => t.text).join('')).toBe(raw)
    expect(tokens!.some((t) => t.kind === 'key' && t.text === '"status"')).toBe(true)
    expect(tokens!.some((t) => t.kind === 'number' && t.text === '429')).toBe(true)
    expect(tokens!.some((t) => t.kind === 'boolean' && t.text === 'false')).toBe(true)
    expect(tokens!.some((t) => t.kind === 'string' && t.text === '"rate limit"')).toBe(true)
    expect(tokens!.some((t) => t.kind === 'null' && t.text === 'null')).toBe(true)
  })

  it('returns null for non-JSON stacks and malformed JSON', () => {
    expect(tokenizeJsonPayload('TypeError: Failed to fetch\n  at app.ts:12')).toBeNull()
    expect(tokenizeJsonPayload('{broken json')).toBeNull()
    expect(tokenizeJsonPayload('')).toBeNull()
  })

  it('preserves script tags verbatim as plain token text without escaping loss', () => {
    const raw = '{"html":"<script>alert(1)</script>"}'
    const tokens = tokenizeJsonPayload(raw)
    expect(tokens).not.toBeNull()
    expect(tokens!.map((t) => t.text).join('')).toBe(raw)
  })
})
