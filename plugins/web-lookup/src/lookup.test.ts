import { expect, it } from 'vitest'
import { defaults, lookupUrl, normalizeTargets } from './lookup'
it('encodes selected text once without changing the target origin', () => {
  const input = '中文 & a=1 #? / 😀'
  const href = lookupUrl('https://example.org/search?q={text}', input)
  const url = new URL(href)
  expect(href).toBe(url.href)
  expect(url.origin).toBe('https://example.org')
  expect(url.searchParams.get('q')).toBe(input)
})
it('accepts valid fixed-origin HTTPS templates across path, query, fragment, and port', () => {
  expect(lookupUrl('https://en.wikipedia.org/wiki/{text}', 'Spaced repetition')).toBe(
    'https://en.wikipedia.org/wiki/Spaced%20repetition',
  )
  expect(lookupUrl('HTTPS://example.org:8443/search#q={text}', 'hello world')).toBe(
    'https://example.org:8443/search#q=hello%20world',
  )
})
it.each([
  'javascript:{text}',
  'http://example.org/?q={text}',
  'https://{text}.org/',
  'https://{text}.example.com/',
  'https:/{text}.evil.com/',
  'https:{text}.evil.com/',
  'https:///{text}.evil.com/',
  'https://example.org:{text}/search',
  'https://{text}@example.org/search',
  'https://user:{text}@example.org/search',
  'https://user:pass@example.org/?q={text}',
  'file:///{text}',
  'https://example.org/search',
])('rejects unsafe or incomplete target %s', (template) => {
  expect(() => lookupUrl(template, 'text')).toThrow()
})
it('bounds content and validates stored targets without accepting duplicate identities', () => {
  expect(() => lookupUrl(defaults()[0]!.template, 'x'.repeat(10001))).toThrow()
  expect(() => normalizeTargets([defaults()[0], defaults()[0]])).toThrow()
  expect(normalizeTargets([])).toEqual([])
  expect(normalizeTargets(defaults())).toEqual(defaults())
})
