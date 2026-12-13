import { renderMarkdown } from '../core/content'
import { duration, locale, t } from '../i18n'
import {
  isValidRelayUrl,
  type SyncConflictItem,
  type SyncPreviewSummary,
  type SyncProgress,
  type SyncStage,
} from './ui'

export type InvitePreview =
  | { valid: true; host: string; hasAccessToken: boolean }
  | { valid: false; reason: 'empty' | 'invalid' }

export interface DiffSegment {
  type: 'same' | 'add' | 'del'
  text: string
}

export interface TagDiffEntry {
  tag: string
  status: 'same' | 'add' | 'del'
}

export interface ScheduleSummary {
  dueRelative: string
  dueExact: string
  interval: string | null
  reps: number
  lapses: number
  lastRating: { label: string; tone: 'again' | 'hard' | 'good' | 'easy' } | null
}

export interface RecordFieldSummary {
  label: string
  value: string
  markdown?: boolean
}

export interface ConflictGroup {
  key: string
  isStructure: boolean
  store: string
  recordId: string
  title: string
  items: SyncConflictItem[]
  resolvedCount: number
  totalCount: number
  allResolved: boolean
  uniformChoice: 'local' | 'remote' | 'mixed' | null
}

const FRIENDLY_SYNC_TEXT: Record<string, string> = {
  '部分更新缺少前序记录，请继续同步以补齐缺失记录。': '还有部分更新没收全，稍后再同步一次即可。',
  '端到端解密失败，同步组密钥不匹配或密文已被篡改。':
    '无法解开收到的数据：邀请可能来自另一个同步，或数据在传输中损坏。',
  '中继检测到重复序号但内容不一致的冲突事件，已停止上传以保护同步日志。':
    '服务器上的同步记录不一致，已暂停上传以保护数据。请查看日志。',
  '公网中继服务不可用，请检查中继地址或稍后重试。':
    '同步服务器暂时不可用，请检查服务器地址或稍后重试。',
  '中继请求过于频繁，请稍后重试。': '同步请求过于频繁，请稍后重试。',
  '无法连接公网中继，请检查中继地址和网络连接。':
    '无法连接同步服务器，请检查服务器地址和网络连接。',
  '与中继的连接已断开，已收到的更新保留，可以重新同步。':
    '与同步服务器的连接已断开，已收到的更新保留，可以重新同步。',
  '连接中继超时，请检查网络或中继状态后重试。':
    '连接同步服务器超时，请检查网络或服务器状态后重试。',
  '中继认证失败，请检查访问令牌或同步组邀请。': '同步服务器认证失败，请检查访问令牌或同步邀请。',
  '中继协议版本不兼容，请更新客户端或中继服务。':
    '同步服务器版本不兼容，请更新 Repeaty 或同步服务器。',
  '请先填写并保存公网中继地址。': '请先填写同步服务器地址。',
  '请输入有效的 HTTPS 中继地址（本机调试仅允许 http://localhost、127.0.0.1 或 [::1]）。':
    '请输入有效的 HTTPS 服务器地址（本机调试仅允许 http://localhost、127.0.0.1 或 [::1]）。',
  '同步操作未完成，请检查中继配置和待处理状态后重试。':
    '同步操作未完成，请检查同步服务器配置和待处理状态后重试。',
  '当前学习库已加入其他同步组，请先退出后再加入新组。':
    '当前学习库已在另一组同步中，请先在「高级 → 退出同步」后再加入。',
  '中继连接正常，协议兼容。': '同步服务器连接正常。',
  '中继配置已保存。': '同步服务器配置已保存。',
}

export function friendlySyncMessage(raw: string): string {
  if (!raw) return ''
  return raw
    .split('\n')
    .map((line) => t(FRIENDLY_SYNC_TEXT[line] ?? line))
    .join('\n')
}

export function parseRelayHost(url: string): string {
  const trimmed = url.trim()
  if (!trimmed) return ''
  try {
    const parsed = new URL(trimmed)
    return parsed.host || parsed.hostname || trimmed
  } catch {
    return trimmed
  }
}

/**
 * Validates v2 invite JSON client-side and extracts ONLY the sync server host.
 * Never returns or exposes `groupKey`, `accessToken`, or `groupId`.
 */
export function parseInvitePreview(raw: string): InvitePreview {
  const trimmed = raw.trim()
  if (!trimmed) return { valid: false, reason: 'empty' }
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return { valid: false, reason: 'invalid' }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { valid: false, reason: 'invalid' }
  }
  const record = parsed as Record<string, unknown>
  if (
    record.version !== 2 ||
    typeof record.groupId !== 'string' ||
    !record.groupId.trim() ||
    typeof record.groupKey !== 'string' ||
    !record.groupKey.trim() ||
    typeof record.relayUrl !== 'string' ||
    !isValidRelayUrl(record.relayUrl)
  ) {
    return { valid: false, reason: 'invalid' }
  }
  if (
    record.accessToken !== undefined &&
    (typeof record.accessToken !== 'string' || /[\u0000-\u001f\u007f\s]/.test(record.accessToken))
  ) {
    return { valid: false, reason: 'invalid' }
  }
  const host = parseRelayHost(record.relayUrl)
  if (!host) return { valid: false, reason: 'invalid' }
  return {
    valid: true,
    host,
    hasAccessToken: typeof record.accessToken === 'string' && record.accessToken.length > 0,
  }
}

export function shortDeviceId(id: string | undefined): string {
  if (!id) return ''
  const trimmed = id.trim()
  return trimmed.length > 8 ? trimmed.slice(0, 8) : trimmed
}

export function formatRelativeTime(iso: string | null | undefined, now = new Date()): string {
  if (!iso) return ''
  const timestamp = Date.parse(iso)
  if (!Number.isFinite(timestamp)) return ''
  const diffSeconds = Math.round((timestamp - now.getTime()) / 1000)
  const absSeconds = Math.abs(diffSeconds)
  if (absSeconds < 45) return t('刚刚')
  try {
    const rtf = new Intl.RelativeTimeFormat(locale.value, { numeric: 'auto' })
    const absMinutes = Math.round(absSeconds / 60)
    if (absMinutes < 60) return rtf.format(Math.round(diffSeconds / 60), 'minute')
    const absHours = Math.round(absMinutes / 60)
    if (absHours < 24) return rtf.format(Math.round(diffSeconds / 3600), 'hour')
    const absDays = Math.round(absHours / 24)
    if (absDays < 30) return rtf.format(Math.round(diffSeconds / 86400), 'day')
    const absMonths = Math.round(absDays / 30)
    if (absMonths < 12) return rtf.format(Math.round(diffSeconds / (86400 * 30)), 'month')
    return rtf.format(Math.round(diffSeconds / (86400 * 365)), 'year')
  } catch {
    return new Date(timestamp).toLocaleString(locale.value)
  }
}

export function formatStageLabel(
  stage: SyncStage | undefined,
  progress: SyncProgress | null | undefined,
): string {
  const labels: Record<SyncStage, string> = {
    idle: '正在处理同步',
    uploading: '正在上传更改',
    'uploading-attachments': '正在上传附件',
    downloading: '正在下载更新',
    'downloading-attachments': '正在下载附件',
    planning: '正在核对更新',
    applying: '正在合入更新',
  }
  const base = t(labels[stage ?? 'idle'] ?? '正在处理同步')
  if (progress && progress.total > 0) {
    return `${base} (${Math.min(progress.done, progress.total)}/${progress.total})`
  }
  return base
}

export function formatPreviewSummary(summary: SyncPreviewSummary | null | undefined): string {
  if (!summary || summary.total <= 0) return ''
  const parts: string[] = []
  if (summary.cards) parts.push(t('{count} 张卡片', { count: summary.cards }))
  if (summary.notes) parts.push(t('{count} 条笔记', { count: summary.notes }))
  if (summary.reviews) parts.push(t('{count} 次评分', { count: summary.reviews }))
  if (summary.sources) parts.push(t('{count} 份材料', { count: summary.sources }))
  if (summary.decks) parts.push(t('{count} 个卡组', { count: summary.decks }))
  if (summary.plugins) parts.push(t('{count} 项插件数据', { count: summary.plugins }))
  if (summary.other) parts.push(t('{count} 项其他更改', { count: summary.other }))
  return parts.join(' · ')
}

const STORES: Record<string, string> = {
  library: '学习库结构',
  notes: '笔记',
  cards: '卡片',
  decks: '卡组',
  sources: '学习材料',
  reviews: '评分记录',
  practices: '练习记录',
  attempts: '答题记录',
  media: '附件',
  documents: '笔记正文',
  savedSearches: '保存的搜索',
  studySettings: '学习设置',
  studyEvents: '学习事件',
  studyActivity: '学习活动',
  fsrsModels: '记忆模型',
  materialFolders: '材料文件夹',
  materialCollections: '材料集合',
  materialReceipts: '材料记录',
  sourceConnections: '材料连接',
  sourceCandidates: '候选材料',
  automationReceipts: '自动化记录',
}

const FIELDS: Record<string, string> = {
  front: '问题',
  back: '答案',
  title: '标题',
  name: '名称',
  description: '说明',
  schedule: '复习安排',
  tags: '标签',
  deckId: '所属卡组',
  noteId: '所属笔记',
  sourceId: '来源材料',
  frontMedia: '问题附件',
  backMedia: '答案附件',
  content: '正文',
  text: '正文',
  data: '插件内容',
  plugin: '插件内容',
  suspended: '暂停状态',
  variant: '卡片变体',
  position: '顺序',
  parentId: '所属文件夹',
  rating: '评分',
  code: '作答代码',
  format: '内容格式',
  type: '内容类型',
}

const TEXT_FIELDS = new Set([
  'front',
  'back',
  'title',
  'name',
  'description',
  'content',
  'text',
  'code',
])

const MARKDOWN_FIELDS = new Set(['front', 'back', 'content', 'text', 'description'])

export function storeLabel(store: string): string {
  if (store === 'values:settings') return t('插件设置')
  if (store.startsWith('values:')) return t('插件数据')
  if (store.startsWith('retired:')) {
    return `${t('已退役')} · ${t(STORES[store.slice(8)] ?? '学习记录')}`
  }
  return t(STORES[store] ?? '学习记录')
}

export function fieldLabel(field: string): string {
  return t(FIELDS[field] ?? '内容字段')
}

export function isStructuralConflict(item: SyncConflictItem): boolean {
  return item.resolvable === false || item.kind === 'structure' || item.store === 'library'
}

export function isDeleteEditConflict(item: SyncConflictItem): boolean {
  if (isStructuralConflict(item)) return false
  if (item.kind === 'delete-edit') return true
  if (item.fields.length === 0) {
    const localMissing = item.local === null || item.local === undefined
    const remoteMissing = item.remote === null || item.remote === undefined
    return localMissing !== remoteMissing
  }
  return false
}

export function isScheduleConflict(item: SyncConflictItem): boolean {
  return item.kind === 'schedule' || item.fields.includes('schedule')
}

export function isTextFieldConflict(item: SyncConflictItem): boolean {
  return item.fields.some((field) => TEXT_FIELDS.has(field))
}

export function isMarkdownFieldConflict(item: SyncConflictItem): boolean {
  return item.fields.some((field) => MARKDOWN_FIELDS.has(field))
}

export function groupConflicts(conflicts: readonly SyncConflictItem[]): ConflictGroup[] {
  const recordOrder: string[] = []
  const byRecord = new Map<string, SyncConflictItem[]>()
  const structural: SyncConflictItem[] = []

  for (const item of conflicts) {
    if (isStructuralConflict(item)) {
      structural.push(item)
      continue
    }
    const key = `${item.store}\0${item.recordId || item.id}`
    const bucket = byRecord.get(key)
    if (bucket) {
      bucket.push(item)
    } else {
      recordOrder.push(key)
      byRecord.set(key, [item])
    }
  }

  const groups: ConflictGroup[] = recordOrder.map((key) => {
    const items = byRecord.get(key)!
    const first = items[0]!
    const resolvedCount = items.filter((entry) => Boolean(entry.choice)).length
    const totalCount = items.length
    const allResolved = totalCount > 0 && resolvedCount === totalCount
    let uniformChoice: ConflictGroup['uniformChoice'] = null
    if (resolvedCount > 0) {
      const choices = new Set(items.map((entry) => entry.choice).filter(Boolean))
      if (allResolved && choices.size === 1) {
        uniformChoice = items[0]!.choice ?? null
      } else {
        uniformChoice = 'mixed'
      }
    }
    return {
      key,
      isStructure: false,
      store: first.store,
      recordId: first.recordId,
      title: first.label || first.recordId.slice(0, 12) || storeLabel(first.store),
      items,
      resolvedCount,
      totalCount,
      allResolved,
      uniformChoice,
    }
  })

  if (structural.length > 0) {
    groups.push({
      key: '__structure__',
      isStructure: true,
      store: 'library',
      recordId: '',
      title: t('暂无法合入'),
      items: structural,
      resolvedCount: 0,
      totalCount: structural.length,
      allResolved: false,
      uniformChoice: null,
    })
  }

  return groups
}

const TOKEN_PATTERN =
  /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]|[^\s\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]+|\s+/g
const MAX_LCS_TOKENS = 400

function tokenize(text: string): string[] {
  return text.match(TOKEN_PATTERN) ?? []
}

function mergeSegments(segments: DiffSegment[]): DiffSegment[] {
  const merged: DiffSegment[] = []
  for (const segment of segments) {
    if (!segment.text) continue
    const last = merged.at(-1)
    if (last && last.type === segment.type) last.text += segment.text
    else merged.push({ ...segment })
  }
  return merged
}

/** Word/CJK-character diff against a common base. Always rendered via escaped text nodes. */
export function computeWordDiff(baseText: string, targetText: string): DiffSegment[] {
  if (baseText === targetText) {
    return targetText ? [{ type: 'same', text: targetText }] : []
  }
  if (!baseText) return [{ type: 'add', text: targetText }]
  if (!targetText) return [{ type: 'del', text: baseText }]

  const left = tokenize(baseText)
  const right = tokenize(targetText)

  if (left.length > MAX_LCS_TOKENS || right.length > MAX_LCS_TOKENS) {
    let prefix = 0
    const minLen = Math.min(left.length, right.length)
    while (prefix < minLen && left[prefix] === right[prefix]) prefix++
    let suffix = 0
    while (
      suffix < minLen - prefix &&
      left[left.length - 1 - suffix] === right[right.length - 1 - suffix]
    ) {
      suffix++
    }
    return mergeSegments([
      { type: 'same', text: left.slice(0, prefix).join('') },
      { type: 'del', text: left.slice(prefix, left.length - suffix).join('') },
      { type: 'add', text: right.slice(prefix, right.length - suffix).join('') },
      { type: 'same', text: suffix > 0 ? left.slice(left.length - suffix).join('') : '' },
    ])
  }

  const m = left.length
  const n = right.length
  const cols = n + 1
  const dp = new Uint16Array((m + 1) * cols)
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i * cols + j] =
        left[i] === right[j]
          ? dp[(i + 1) * cols + (j + 1)]! + 1
          : Math.max(dp[(i + 1) * cols + j]!, dp[i * cols + (j + 1)]!)
    }
  }

  const result: DiffSegment[] = []
  let i = 0
  let j = 0
  while (i < m && j < n) {
    if (left[i] === right[j]) {
      result.push({ type: 'same', text: left[i]! })
      i++
      j++
    } else if (dp[(i + 1) * cols + j]! >= dp[i * cols + (j + 1)]!) {
      result.push({ type: 'del', text: left[i]! })
      i++
    } else {
      result.push({ type: 'add', text: right[j]! })
      j++
    }
  }
  while (i < m) {
    result.push({ type: 'del', text: left[i]! })
    i++
  }
  while (j < n) {
    result.push({ type: 'add', text: right[j]! })
    j++
  }
  return mergeSegments(result)
}

/** Uses the host's DOMPurify-sanitized Markdown renderer; unsafe HTML/scripts are stripped. */
export function renderSafeMarkdown(text: string): string {
  return renderMarkdown(text)
}

export function diffTags(base: unknown, target: unknown): TagDiffEntry[] | null {
  if (!Array.isArray(target)) return null
  const targetTags = target.filter((item): item is string => typeof item === 'string')
  const baseTags = Array.isArray(base)
    ? base.filter((item): item is string => typeof item === 'string')
    : null
  if (!baseTags) {
    return targetTags.map((tag) => ({ tag, status: 'same' }))
  }
  const baseSet = new Set(baseTags)
  const targetSet = new Set(targetTags)
  const entries: TagDiffEntry[] = []
  for (const tag of targetTags) {
    entries.push({ tag, status: baseSet.has(tag) ? 'same' : 'add' })
  }
  for (const tag of baseTags) {
    if (!targetSet.has(tag)) entries.push({ tag, status: 'del' })
  }
  return entries
}

const RATING_MAP: Record<number, { label: string; tone: 'again' | 'hard' | 'good' | 'easy' }> = {
  1: { label: '重来', tone: 'again' },
  2: { label: '困难', tone: 'hard' },
  3: { label: '良好', tone: 'good' },
  4: { label: '简单', tone: 'easy' },
}

export function formatScheduleSummary(value: unknown, now = new Date()): ScheduleSummary | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const schedule = value as {
    due?: unknown
    reps?: unknown
    lapses?: unknown
    scheduled_days?: unknown
    stability?: unknown
    last_review?: unknown
    lastRating?: unknown
    rating?: unknown
  }
  if (
    typeof schedule.due !== 'string' ||
    !Number.isFinite(Date.parse(schedule.due)) ||
    typeof schedule.reps !== 'number' ||
    typeof schedule.lapses !== 'number'
  ) {
    return null
  }
  let interval: string | null = null
  if (typeof schedule.scheduled_days === 'number' && Number.isFinite(schedule.scheduled_days)) {
    const days = Math.round(schedule.scheduled_days)
    if (days >= 1) interval = duration(days, 'day')
  } else if (
    typeof schedule.last_review === 'string' &&
    Number.isFinite(Date.parse(schedule.last_review))
  ) {
    const diffDays = Math.round(
      (Date.parse(schedule.due) - Date.parse(schedule.last_review)) / 86_400_000,
    )
    if (diffDays >= 1) interval = duration(diffDays, 'day')
  } else if (typeof schedule.stability === 'number' && schedule.stability >= 1) {
    interval = duration(Math.round(schedule.stability), 'day')
  }
  const ratingNumber =
    typeof schedule.lastRating === 'number'
      ? schedule.lastRating
      : typeof schedule.rating === 'number'
        ? schedule.rating
        : undefined
  const ratingInfo = ratingNumber ? (RATING_MAP[ratingNumber] ?? null) : null
  return {
    dueRelative: formatRelativeTime(schedule.due, now),
    dueExact: new Date(schedule.due).toLocaleString(locale.value),
    interval,
    reps: schedule.reps,
    lapses: schedule.lapses,
    lastRating: ratingInfo ? { label: t(ratingInfo.label), tone: ratingInfo.tone } : null,
  }
}

export function summarizeRecordFields(
  value: unknown,
  deckNames?: ReadonlyMap<string, string>,
): RecordFieldSummary[] | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const rows: RecordFieldSummary[] = []
  const priorityKeys = [
    'front',
    'back',
    'title',
    'name',
    'description',
    'content',
    'text',
    'deckId',
    'tags',
    'suspended',
    'schedule',
  ]
  for (const key of priorityKeys) {
    if (!Object.hasOwn(record, key)) continue
    const raw = record[key]
    if (raw === undefined || raw === null || raw === '') continue
    if (key === 'deckId' && typeof raw === 'string') {
      rows.push({ label: fieldLabel(key), value: deckNames?.get(raw) ?? shortDeviceId(raw) })
    } else if (key === 'tags' && Array.isArray(raw)) {
      const tags = raw.filter((item): item is string => typeof item === 'string')
      if (tags.length) rows.push({ label: fieldLabel(key), value: tags.join(', ') })
    } else if (key === 'suspended' && typeof raw === 'boolean') {
      rows.push({ label: fieldLabel(key), value: t(raw ? '已暂停' : '未暂停') })
    } else if (key === 'schedule') {
      const summary = formatScheduleSummary(raw)
      if (summary) {
        rows.push({
          label: fieldLabel(key),
          value: `${summary.dueRelative} · ${t('复习次数')} ${summary.reps}`,
        })
      }
    } else if (typeof raw === 'string') {
      const cleaned = raw.trim()
      if (cleaned) {
        rows.push({
          label: fieldLabel(key),
          value: cleaned,
          markdown: MARKDOWN_FIELDS.has(key) && record.format !== 'plain',
        })
      }
    }
  }
  return rows.length ? rows : null
}

export function formatTechnicalJson(value: unknown): string {
  if (value === undefined) return t('此字段不存在')
  if (value === null) return t('此记录已删除')
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value, null, 2) ?? '—'
  } catch {
    return t('无法显示此版本，请重新检查。')
  }
}
