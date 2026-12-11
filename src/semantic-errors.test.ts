import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { LocalizedError, msg, setLocale, t } from './i18n'
import { formatRawLog, redactSensitiveText, semanticizeNotification } from './semantic-errors'

describe('semantic error sanitization', () => {
  it('converts raw JSON strings and serialized Zod arrays into semantic text while keeping raw log', () => {
    setLocale('zh-CN')
    const zodJson = semanticizeNotification(
      '[{"code":"too_big","path":["notes",0,"front"],"message":"Too long"}]',
      { level: 'error' },
    )
    expect(zodJson.mode).toBe('modal')
    expect(t(zodJson.title!)).toBe('输入格式不正确')
    expect(t(zodJson.text)).toContain('notes.0.front')
    expect(zodJson.raw).toContain('"too_big"')

    const rawObject = semanticizeNotification('{"status":500,"detail":"internal"}', {
      level: 'warning',
    })
    expect(rawObject.mode).toBe('toast')
    expect(t(rawObject.text)).toContain('操作返回了技术详情')
    expect(rawObject.raw).toContain('"status": 500')
  })

  it('maps live ZodError instances to field messages and formats issues as JSON for logs', () => {
    const schema = z.object({ name: z.string().min(1) })
    const parsed = schema.safeParse({ name: '' })
    expect(parsed.success).toBe(false)
    if (parsed.success) return

    const result = semanticizeNotification(parsed.error, { level: 'error' })
    expect(result.mode).toBe('modal')
    expect(result.code).toBe('validation-error')
    expect(t(result.text)).toContain('name')
    expect(result.raw).toContain('"ZodError"')
  })

  it('maps technical error codes and runtime stacks to semantic messages', () => {
    const codeResult = semanticizeNotification(new Error('stale-workspace-session'), {
      level: 'error',
    })
    expect(codeResult.mode).toBe('modal')
    expect(codeResult.channel).toBe('workspace')
    expect(codeResult.code).toBe('stale-workspace-session')
    expect(t(codeResult.text)).toContain('学习库已切换')

    const fetchResult = semanticizeNotification(new TypeError('Failed to fetch'), {
      level: 'error',
    })
    expect(fetchResult.mode).toBe('modal')
    expect(fetchResult.code).toBe('network-error')
    expect(t(fetchResult.text)).toContain('网络请求失败')
    expect(fetchResult.raw).toContain('Failed to fetch')

    const unknownCode = semanticizeNotification('custom-native-fault', { level: 'error' })
    expect(unknownCode.mode).toBe('modal')
    expect(unknownCode.code).toBe('custom-native-fault')
    expect(t(unknownCode.text)).toContain('操作未能完成')
  })

  it('keeps recoverable LocalizedError notices as toasts while escalating blocking storage errors to modals', () => {
    const recoverable = semanticizeNotification(new LocalizedError(msg('文件不是有效的 JSON。')), {
      level: 'error',
    })
    expect(recoverable.mode).toBe('toast')
    expect(t(recoverable.text)).toBe('文件不是有效的 JSON。')

    const quota = semanticizeNotification(
      new LocalizedError(msg('浏览器存储空间不足，未保存本次修改。请先导出备份。')),
      { level: 'error' },
    )
    expect(quota.mode).toBe('toast')
    expect(t(quota.text)).toContain('存储空间不足')

    const blocking = semanticizeNotification(
      new LocalizedError(msg('无法读写工作目录，请检查磁盘空间和文件权限。')),
      { level: 'error' },
    )
    expect(blocking.mode).toBe('modal')
    expect(t(blocking.text)).toContain('无法读写工作目录')
  })

  it('redacts sensitive credentials and bearer tokens from raw logs', () => {
    const redacted = redactSensitiveText(
      '{"groupKey":"super-secret","accessToken":"tok_123"} Authorization: Bearer abcdef123456',
    )
    expect(redacted).not.toContain('super-secret')
    expect(redacted).not.toContain('tok_123')
    expect(redacted).not.toContain('abcdef123456')
    expect(redacted).toContain('[REDACTED]')

    const circular: Record<string, unknown> = { password: 'hidden' }
    circular.self = circular
    const formatted = formatRawLog(circular)
    expect(formatted).toContain('[Circular]')
    expect(formatted).not.toContain('hidden')
  })
})
