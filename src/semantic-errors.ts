import { ZodError } from 'zod'
import { en } from './i18n/en'
import {
  LocalizedError,
  msg,
  t,
  validationMessage,
  type DisplayMessage,
  type MessageKey,
} from './i18n'
import type { NotificationLevel } from './preferences'

export const LOG_LEVELS = ['debug', 'info', 'warning', 'error'] as const
export type LogLevel = (typeof LOG_LEVELS)[number]

export const LOG_CHANNELS = [
  'notifications',
  'workspace',
  'sync',
  'plugins',
  'diagnostics',
  'system',
] as const
export type LogChannel = (typeof LOG_CHANNELS)[number]

export type NotificationPresentation = 'auto' | 'toast' | 'modal'

export interface SemanticOptions {
  level?: NotificationLevel
  context?: string
  title?: DisplayMessage
  hint?: DisplayMessage
  raw?: unknown
  code?: string
  channel?: LogChannel
  presentation?: NotificationPresentation
}

export interface SemanticNotification {
  title?: DisplayMessage
  text: DisplayMessage
  hint?: DisplayMessage
  raw?: string
  code?: string
  channel: LogChannel
  mode: 'toast' | 'modal'
}

const MAX_RAW_CHARS = 64 * 1024

const SENSITIVE_JSON_FIELD =
  /("(?:groupKey|accessToken|apiKey|secret|password|token|authorization|cookie)"\s*:\s*")([^"]*)(")/gi
const SENSITIVE_KV =
  /(\b(?:groupKey|accessToken|apiKey|secret|password|cookie)\s*[:=]\s*)([^\s,;]+)/gi
const BEARER_TOKEN = /(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi

/** Strip credentials or bearer tokens before recording raw diagnostic/error details in logs. */
export function redactSensitiveText(input: string): string {
  return input
    .replace(SENSITIVE_JSON_FIELD, '$1[REDACTED]$3')
    .replace(BEARER_TOKEN, '$1[REDACTED]')
    .replace(SENSITIVE_KV, '$1[REDACTED]')
}

function truncateRaw(text: string): string {
  const redacted = redactSensitiveText(text)
  if (redacted.length <= MAX_RAW_CHARS) return redacted
  return `${redacted.slice(0, MAX_RAW_CHARS)}\n… [truncated ${redacted.length - MAX_RAW_CHARS} chars]`
}

function safeJsonStringify(value: unknown): string {
  const seen = new WeakSet<object>()
  return JSON.stringify(
    value,
    (_key, current: unknown) => {
      if (current instanceof Error) {
        return {
          name: current.name,
          message: current.message,
          ...(current.stack ? { stack: current.stack } : {}),
        }
      }
      if (typeof current === 'bigint') return current.toString()
      if (current && typeof current === 'object') {
        if (seen.has(current)) return '[Circular]'
        seen.add(current)
      }
      return current
    },
    2,
  )
}

/** Serialize arbitrary raw errors, JSON payloads, or strings into a safe log representation. */
export function formatRawLog(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (value instanceof ZodError) {
    return truncateRaw(safeJsonStringify({ name: 'ZodError', issues: value.issues }))
  }
  if (value instanceof Error) {
    const lines = [`${value.name}: ${value.message}`]
    if (value.stack && !value.stack.startsWith(lines[0]!)) lines.push(value.stack)
    else if (value.stack) lines[0] = value.stack
    if ('cause' in value && value.cause !== undefined) {
      const causeText = formatRawLog(value.cause)
      if (causeText) lines.push(`Caused by:\n${causeText}`)
    }
    return truncateRaw(lines.join('\n'))
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return undefined
    const parsed = tryParseJsonPayload(trimmed)
    if (parsed !== undefined) {
      try {
        return truncateRaw(safeJsonStringify(parsed))
      } catch {
        return truncateRaw(trimmed)
      }
    }
    return truncateRaw(trimmed)
  }
  try {
    return truncateRaw(safeJsonStringify(value))
  } catch {
    return truncateRaw(String(value))
  }
}

function tryParseJsonPayload(text: string): unknown {
  const candidate = text.replace(/^(?:ZodError|Error|SyntaxError):\s*/i, '').trim()
  if (
    !(candidate.startsWith('{') && candidate.endsWith('}')) &&
    !(candidate.startsWith('[') && candidate.endsWith(']'))
  )
    return undefined
  try {
    const parsed: unknown = JSON.parse(candidate)
    if (parsed && typeof parsed === 'object') return parsed
  } catch {
    return undefined
  }
  return undefined
}

interface SerializedZodIssue {
  code?: unknown
  path?: unknown
  message?: unknown
}

function extractZodIssueField(parsed: unknown): string | undefined {
  if (!Array.isArray(parsed) || !parsed.length) return undefined
  const first = parsed[0] as SerializedZodIssue | undefined
  if (!first || typeof first !== 'object' || typeof first.code !== 'string') return undefined
  if (!Array.isArray(first.path)) return undefined
  if (typeof first.message !== 'string') return undefined
  return first.path.map((segment) => String(segment)).join('.')
}

const KNOWN_ERROR_CODES: Record<
  string,
  { message: MessageKey; hint?: MessageKey; channel?: LogChannel; title?: MessageKey }
> = {
  'stale-workspace-session': {
    title: '工作目录异常',
    message: '学习库已切换，请重新打开当前内容。',
    hint: '当前学习库状态已变化，请重新打开当前页面或刷新后重试。',
    channel: 'workspace',
  },
  'working-file-changed': {
    title: '工作目录异常',
    message: '文件已在外部修改，请先在工作目录页面检查并接受修改。',
    channel: 'workspace',
  },
  'revision-conflict': {
    title: '工作目录异常',
    message: '学习库内容已变化，请重新载入。',
    hint: '当前学习库状态已变化，请重新打开当前页面或刷新后重试。',
    channel: 'workspace',
  },
  'workspace-not-open': {
    title: '工作目录异常',
    message: '请先创建或打开工作目录。',
    channel: 'workspace',
  },
  'workspace-changed': {
    title: '工作目录异常',
    message: '学习库已切换，请重新打开当前内容。',
    channel: 'workspace',
  },
  'permission-denied': {
    title: '工作目录异常',
    message: '无法访问工作目录，请检查文件夹权限。',
    hint: '请确认文件权限和磁盘空间正常后重试。',
    channel: 'workspace',
  },
  'storage-error': {
    title: '工作目录异常',
    message: '无法读写工作目录，请检查磁盘空间和文件权限。',
    hint: '请确认文件权限和磁盘空间正常后重试。',
    channel: 'workspace',
  },
  'invalid-data': {
    title: '输入格式不正确',
    message: '内容无效，修改未保存。',
    hint: '请检查输入内容或文件格式后重试。',
    channel: 'workspace',
  },
  'invalid-scan': {
    title: '工作目录异常',
    message: '文件格式或引用无效，请检查后重新扫描。',
    hint: '请在输出日志中查看完整原始记录以便排查。',
    channel: 'workspace',
  },
  'not-found': {
    title: '工作目录异常',
    message: '内容已不存在，请重新载入。',
    channel: 'workspace',
  },
  'plugin-network-error': {
    title: '插件运行异常',
    message: '网络请求失败，请检查网络连接后重试。',
    hint: '请检查网络连接或代理配置后重试。',
    channel: 'plugins',
  },
  'plugin-request-cancelled': {
    title: '插件运行异常',
    message: '请求已取消。',
    channel: 'plugins',
  },
  'plugin-activation-ended': {
    title: '插件运行异常',
    message: '插件已卸载或学习库已切换。',
    channel: 'plugins',
  },
  'plugin-limit': {
    title: '插件运行异常',
    message: '插件包超过大小限制。',
    channel: 'plugins',
  },
  'plugin-unavailable': {
    title: '插件运行异常',
    message: '插件包不存在。',
    channel: 'plugins',
  },
  'plugin-not-trusted': {
    title: '插件运行异常',
    message: '此设备尚未信任此插件包。启用前请确认代码来源。',
    channel: 'plugins',
  },
  'empty-selection': {
    title: '操作失败',
    message: '此选区缺少文本投影位置。',
    channel: 'workspace',
  },
  'missing-projection': {
    title: '操作失败',
    message: '此选区缺少文本投影位置。',
    channel: 'workspace',
  },
  'invalid-projection': {
    title: '操作失败',
    message: '此选区缺少文本投影位置。',
    channel: 'workspace',
  },
}

const TECHNICAL_CODE_PATTERN = /^[a-z][a-z0-9]*(?:[-_][a-z0-9]+)+$/
const STACK_TRACE_PATTERN = /\n\s*(?:at\s+\S+|@\S+:\d+)/
const JS_ERROR_PREFIX = /^(?:TypeError|SyntaxError|ReferenceError|RangeError|URIError|EvalError):/

function inferChannel(context?: string, code?: string): LogChannel {
  const probe = `${context ?? ''} ${code ?? ''}`.toLowerCase()
  if (probe.includes('sync')) return 'sync'
  if (
    probe.includes('workspace') ||
    probe.includes('backup') ||
    probe.includes('working-file') ||
    probe.includes('revision')
  )
    return 'workspace'
  if (probe.includes('plugin') || probe.includes('model-')) return 'plugins'
  if (probe.includes('diagnostic')) return 'diagnostics'
  if (probe.includes('collection') || probe.includes('capture')) return 'system'
  return 'notifications'
}

function inferTitle(
  level: NotificationLevel,
  channel: LogChannel,
  explicit?: DisplayMessage,
): DisplayMessage {
  if (explicit) return explicit
  if (level === 'error') {
    if (channel === 'sync') return '学习库同步异常'
    if (channel === 'workspace') return '工作目录异常'
    if (channel === 'plugins') return '插件运行异常'
    return '操作失败'
  }
  if (level === 'warning') {
    if (channel === 'sync') return '同步提醒'
    if (channel === 'workspace') return '工作目录提醒'
    if (channel === 'plugins') return '插件提醒'
    return '需要注意'
  }
  return '操作提示'
}

function isCatalogMessage(text: string): boolean {
  return Object.hasOwn(en, text)
}

function classifyRawString(
  rawText: string,
  level: NotificationLevel,
): {
  semanticText?: DisplayMessage
  title?: DisplayMessage
  hint?: DisplayMessage
  code?: string
  channel?: LogChannel
  isRaw: boolean
} {
  const trimmed = rawText.trim()
  if (!trimmed) return { isRaw: false }

  const parsedJson = tryParseJsonPayload(trimmed)
  if (parsedJson !== undefined) {
    const zodField = extractZodIssueField(parsedJson)
    if (zodField !== undefined) {
      return {
        title: '输入格式不正确',
        semanticText: msg('字段「{field}」格式不正确，请检查必填内容和取值范围。', {
          field: zodField || msg('内容'),
        }),
        hint: '请检查输入内容或文件格式后重试。',
        code: 'validation-error',
        isRaw: true,
      }
    }
    return {
      title: level === 'error' ? '操作失败' : undefined,
      semanticText: '操作返回了技术详情，已记录到输出日志。',
      hint: '请在输出日志中查看完整原始记录以便排查。',
      code: 'raw-json',
      isRaw: true,
    }
  }

  const normalizedCode = trimmed.replace(/^Error:\s*/i, '')
  const known = KNOWN_ERROR_CODES[normalizedCode]
  if (known) {
    return {
      title: known.title,
      semanticText: known.message,
      hint: known.hint,
      code: normalizedCode,
      channel: known.channel,
      isRaw: true,
    }
  }

  if (TECHNICAL_CODE_PATTERN.test(normalizedCode) && !isCatalogMessage(normalizedCode)) {
    return {
      title: level === 'error' ? '操作失败' : undefined,
      semanticText: '操作未能完成，请重试或查看详细日志。',
      hint: '请在输出日志中查看完整原始记录以便排查。',
      code: normalizedCode,
      channel: inferChannel(undefined, normalizedCode),
      isRaw: true,
    }
  }

  if (/QuotaExceededError/i.test(trimmed)) {
    return {
      title: '存储空间不足',
      semanticText: '本地存储空间不足，请先清理空间或导出备份。',
      hint: '请确认文件权限和磁盘空间正常后重试。',
      code: 'QuotaExceededError',
      channel: 'workspace',
      isRaw: true,
    }
  }

  if (/Failed to fetch|NetworkError|Load failed|ERR_NETWORK|ECONNREFUSED/i.test(trimmed)) {
    return {
      title: '网络请求失败',
      semanticText: '网络请求失败，请检查网络连接后重试。',
      hint: '请检查网络连接或代理配置后重试。',
      code: 'network-error',
      channel: 'system',
      isRaw: true,
    }
  }

  if (/Unexpected token|JSON\.parse|is not valid JSON|SyntaxError:/i.test(trimmed)) {
    return {
      title: '输入格式不正确',
      semanticText: '数据格式解析失败，文件或内容可能已损坏。',
      hint: '请检查输入内容或文件格式后重试。',
      code: 'parse-error',
      isRaw: true,
    }
  }

  if (STACK_TRACE_PATTERN.test(trimmed) || JS_ERROR_PREFIX.test(trimmed)) {
    return {
      title: level === 'error' ? '操作失败' : undefined,
      semanticText: '操作未能完成，请重试或查看详细日志。',
      hint: '请在输出日志中查看完整原始记录以便排查。',
      code: 'runtime-error',
      isRaw: true,
    }
  }

  return { isRaw: false }
}

const BLOCKING_LOCALIZED_KEYS = new Set<string>([
  '无法读写工作目录，请检查磁盘空间和文件权限。',
  '无法访问工作目录，请检查文件夹权限。',
  '找不到工作目录或必要文件。',
  '工作目录已被移动或替换，请重新打开。',
  '不支持这个工作目录格式。',
  '这个学习库已在另一窗口中打开。',
  '学习库已切换，请重新打开当前内容。',
  '学习库内容已变化，请重新载入。',
  '本地数据库版本已更新，请刷新当前页面后重试。',
  '目录中包含链接或不支持的文件，操作已停止。',
  '备份损坏或校验不一致，未恢复任何内容。',
])

/**
 * Normalize notifications and thrown errors so users always see human-readable semantic text,
 * while preserving full raw JSON / error stacks / error codes for the Output Log panel.
 */
export function semanticizeNotification(
  input: DisplayMessage,
  options: SemanticOptions = {},
): SemanticNotification {
  const level: NotificationLevel = options.level ?? 'info'
  const presentation = options.presentation ?? 'auto'
  const explicitRaw = formatRawLog(options.raw)
  let channel = options.channel ?? inferChannel(options.context, options.code)
  let title = options.title
  let hint = options.hint
  let code = options.code
  let text: DisplayMessage = input
  let raw = explicitRaw
  let blocking = false

  if (input instanceof LocalizedError) {
    text = input
    if (!raw && 'cause' in input && input.cause !== undefined) raw = formatRawLog(input.cause)
    blocking = level === 'error' && BLOCKING_LOCALIZED_KEYS.has(input.detail.key)
  } else if (input instanceof ZodError) {
    title = title ?? '输入格式不正确'
    text = validationMessage(input)
    hint = hint ?? '请检查输入内容或文件格式后重试。'
    code = code ?? 'validation-error'
    raw = raw ?? formatRawLog(input)
    blocking = level === 'error'
  } else if (input instanceof Error) {
    if (input instanceof DOMException && input.name === 'AbortError') {
      text = '请求已取消。'
      code = code ?? 'AbortError'
      raw = raw ?? formatRawLog(input)
      blocking = false
    } else if (input instanceof DOMException && input.name === 'QuotaExceededError') {
      title = title ?? '存储空间不足'
      text = '本地存储空间不足，请先清理空间或导出备份。'
      hint = hint ?? '请确认文件权限和磁盘空间正常后重试。'
      code = code ?? 'QuotaExceededError'
      channel = options.channel ?? 'workspace'
      raw = raw ?? formatRawLog(input)
      blocking = false
    } else {
      const classified = classifyRawString(input.message, level)
      if (classified.isRaw && classified.semanticText) {
        title = title ?? classified.title
        text = classified.semanticText
        hint = hint ?? classified.hint
        code = code ?? classified.code
        if (!options.channel && classified.channel) channel = classified.channel
        raw = raw ?? formatRawLog(input)
        blocking = level === 'error'
      } else if (input.message.trim()) {
        text = input.message
        raw = raw ?? formatRawLog(input)
        blocking = level === 'error' && BLOCKING_LOCALIZED_KEYS.has(input.message.trim())
      } else {
        text = '操作未能完成，请重试或查看详细日志。'
        hint = hint ?? '请在输出日志中查看完整原始记录以便排查。'
        raw = raw ?? formatRawLog(input)
        blocking = level === 'error'
      }
    }
  } else if (typeof input === 'string') {
    const classified = classifyRawString(input, level)
    if (classified.isRaw && classified.semanticText) {
      title = title ?? classified.title
      text = classified.semanticText
      hint = hint ?? classified.hint
      code = code ?? classified.code
      if (!options.channel && classified.channel) channel = classified.channel
      raw = raw ?? formatRawLog(input)
      blocking = level === 'error'
    } else {
      text = input
      blocking = level === 'error' && BLOCKING_LOCALIZED_KEYS.has(input.trim())
    }
  } else {
    text = input
    blocking = level === 'error' && BLOCKING_LOCALIZED_KEYS.has(input.key)
  }

  const mode: 'toast' | 'modal' =
    presentation === 'modal'
      ? 'modal'
      : presentation === 'toast'
        ? 'toast'
        : level === 'error' && blocking
          ? 'modal'
          : 'toast'

  return {
    title: inferTitle(level, channel, title),
    text,
    hint,
    raw,
    code,
    channel,
    mode,
  }
}

export function previewMessageText(message: DisplayMessage): string {
  return t(message)
}
