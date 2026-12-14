import { describe, expect, it } from 'vitest'
import { setLocale } from '../i18n'
import {
  abbreviateHomePath,
  formatBytes,
  formatRelativeTime,
  formatSmartDateTime,
} from './format-time'

describe('format-time helpers', () => {
  it('formats relative and smart datetimes cleanly', () => {
    setLocale('zh-CN')
    const now = new Date('2026-12-14T14:30:00')
    expect(formatRelativeTime('2026-12-14T14:29:45', now)).toBe('刚刚')
    expect(formatSmartDateTime('2026-12-14T14:02:00', now)).toBe('今天 14:02')
    expect(formatSmartDateTime('2026-12-13T22:10:00', now)).toBe('昨天 22:10')
  })

  it('formats bytes and abbreviates unix home paths', () => {
    setLocale('zh-CN')
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(1536)).toBe('1.5 KB')
    expect(formatBytes(3.2 * 1024 * 1024)).toBe('3.2 MB')
    expect(abbreviateHomePath('/Users/alice/Learning/repeaty')).toBe('~/Learning/repeaty')
    expect(abbreviateHomePath('/home/charles/Learning/repeaty')).toBe('~/Learning/repeaty')
    expect(abbreviateHomePath('C:\\Users\\alice\\repeaty')).toBe('C:\\Users\\alice\\repeaty')
  })
})
