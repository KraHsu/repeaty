import { computed, shallowRef } from 'vue'
import { z } from 'zod'
import { t } from '../i18n'
import { readSetting, writeSetting } from '../settings-store'
import { renderCard, type Card, type Library, type Note } from '../core/model'
import type { InlineMedia } from '../core/inline-media'
import type { RetiredNote } from '../core/retirement'
import {
  planSync,
  type SyncChoice,
  type SyncConflict,
  type SyncPlan,
  type SyncPlanInput,
} from './merge'
import { libraryFromSnapshot, snapshotToRetired, syncRow, validateSyncSnapshot } from './projection'
import {
  canonicalSyncValue,
  parseSyncClock,
  parseSyncEvents,
  sameSyncValue,
  SYNC_LIMITS,
  type SyncClock,
  type SyncEvent,
  type SyncSnapshot,
} from './protocol'
import type { SyncCommit } from './commit'
import {
  isValidRelayUrl,
  type SyncAction,
  type SyncConflictItem,
  type SyncConflictRecordPreview,
  type SyncDeviceInfo,
  type SyncPreviewSummary,
  type SyncUiController,
  type SyncUiState,
} from './ui'

export type SyncRequest = (method: string, payload?: unknown) => Promise<unknown>
export interface BrowserSyncStorage {
  scope(): string
  readSyncConfig<T = unknown>(key: string): Promise<T | undefined>
  writeSyncConfig(key: string, value: unknown): Promise<void>
  deleteSyncConfig(key: string): Promise<void>
  ensureSyncIdentity?(generate: () => string): Promise<string>
  listSyncValues?(namespace: string): Promise<Record<string, unknown>>
  syncRequest(method: string, payload?: Record<string, unknown>): Promise<unknown>
}
export interface DeviceSyncOptions {
  scope: string
  current(): boolean
  blockedReason(): string | null
  storage?: BrowserSyncStorage
  apply(
    scope: string,
    revision: number,
    library: Library,
    options: { retired: RetiredNote[]; sync: SyncCommit },
  ): Promise<void>
  afterApply?(): Promise<void>
  afterJoin?(): Promise<void>
}
export interface DeviceSyncController extends SyncUiController {
  refresh(): Promise<void>
  dispose(): Promise<void>
  setAutoApply?(enabled: boolean): void
  flushAutoApplyIfReady?(): Promise<boolean>
}
export interface ManagedDeviceSyncController extends DeviceSyncController {
  setAutoApply(enabled: boolean): void
  flushAutoApplyIfReady(): Promise<boolean>
}
export const emptySyncUiState = (): SyncUiState => ({
  available: false,
  phase: 'idle',
  stage: 'idle',
  progress: null,
  enabled: false,
  paused: false,
  deviceId: '',
  groupId: null,
  relayUrl: '',
  hasAccessToken: false,
  invite: null,
  pending: 0,
  outgoingCount: 0,
  lastSyncedAt: null,
  devices: [],
  conflicts: [],
  unresolvedConflictCount: 0,
  preview: null,
  previewSummary: null,
  autoApply: true,
  autoApplyPending: false,
  diagnostics: null,
  message: null,
  error: null,
  blockedReason: null,
})

const count = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)
const journalSchema = z.object({
  groupId: z.string().nullable(),
  clock: z.unknown(),
  pending: count,
  receivedClock: z.unknown().optional(),
})
const statusSchema = z.object({
  transport: z.object({
    protocol: count,
    mode: z.literal('public-relay'),
    deviceId: z.string(),
    enabled: z.boolean(),
    paused: z.boolean(),
    group: z.string().nullable(),
    relayUrl: z.string().nullable(),
    hasAccessToken: z.boolean(),
    errors: z.array(z.string()).max(100),
  }),
  journal: journalSchema,
})
const relayStatusSchema = z.object({
  groupId: z.string(),
  receivedClock: z.unknown(),
})
const healthSchema = z.object({
  protocol: z.literal(2),
  status: z.literal('ok'),
})
const inviteSchema = z.object({
  version: z.literal(2),
  groupId: z.string().min(1),
  relayUrl: z.string().min(1),
  groupKey: z.string().min(1),
  accessToken: z.string().optional(),
})
const snapshotSchema = z.object({ snapshot: z.unknown(), status: journalSchema, revision: count })
const objectSchema = z.object({
  kind: z.enum(['media', 'document']),
  id: z.string().min(1).max(150),
  mime: z.string().max(256),
  hash: z.string().regex(/^[a-f0-9]{64}$/),
  size: count,
})
const relayObjectSchema = objectSchema.extend({ complete: z.boolean() })
const CHUNK_BYTES = 262144
const inventorySchema = z.object({
  objects: z.array(objectSchema).max(200_000),
  chunkSize: z.literal(CHUNK_BYTES),
})
const relayInventorySchema = z.object({
  objects: z.array(relayObjectSchema).max(200_000),
  chunkSize: z.literal(CHUNK_BYTES),
})
const progressSchema = z.object({
  complete: z.boolean(),
  received: z.array(count),
  chunkSize: z.literal(CHUNK_BYTES),
})
const chunkSchema = z.object({
  data: z.string().max(Math.ceil(CHUNK_BYTES / 3) * 4),
  chunkHash: z.string().regex(/^[a-f0-9]{64}$/),
  offset: count,
})
const cancelled = () => new Error('sync-cancelled')
const invalid = () => new Error('sync-invalid-response')
function sameRelayOrigin(left: string, right: string): boolean {
  try {
    return new URL(left).origin === new URL(right).origin
  } catch {
    return false
  }
}

const SYNC_SETTING_PREFIX = 'repeaty.sync'
const autoApplyKey = (scope: string) => `${SYNC_SETTING_PREFIX}.autoApply:${scope}`
const lastSyncedAtKey = (scope: string, groupId: string) =>
  `${SYNC_SETTING_PREFIX}.lastSyncedAt:${scope}:${groupId}`
const relayClockKey = (scope: string, groupId: string) =>
  `${SYNC_SETTING_PREFIX}.relayClock:${scope}:${groupId}`

function safeReadSetting(key: string): string | null {
  try {
    return readSetting(key)
  } catch {
    return null
  }
}

function safeWriteSetting(key: string, value: string): void {
  try {
    writeSetting(key, value)
  } catch {
    /* Storage may be unavailable in non-browser or restricted environments. */
  }
}

function readAutoApply(scope: string): boolean {
  const raw = safeReadSetting(autoApplyKey(scope))
  if (raw === 'false' || raw === '0') return false
  if (raw === 'true' || raw === '1') return true
  return true
}

function readLastSyncedAt(scope: string, groupId: string): string | null {
  const raw = safeReadSetting(lastSyncedAtKey(scope, groupId))
  if (!raw || !Number.isFinite(Date.parse(raw))) return null
  return raw
}

function readRelayClock(scope: string, groupId: string): SyncClock | null {
  const raw = safeReadSetting(relayClockKey(scope, groupId))
  if (!raw) return null
  try {
    return parseSyncClock(JSON.parse(raw))
  } catch {
    return null
  }
}

function saveRelayClock(scope: string, groupId: string, clock: SyncClock): void {
  safeWriteSetting(relayClockKey(scope, groupId), canonicalSyncValue(clock))
}

function mergeClocks(base: SyncClock | null, incoming: SyncClock): SyncClock {
  const next: SyncClock = base ? { ...base } : {}
  for (const [device, seq] of Object.entries(incoming)) {
    const prev = Object.hasOwn(next, device) ? next[device]! : 0
    next[device] = Math.max(prev, seq)
  }
  return next
}

function computeOutgoingCount(
  localClock: SyncClock,
  deviceId: string,
  relayClock: SyncClock | null,
  hasGroup: boolean,
): number {
  if (!hasGroup) return 0
  if (relayClock) {
    let total = 0
    for (const [dev, seq] of Object.entries(localClock)) {
      const confirmed = Object.hasOwn(relayClock, dev) ? relayClock[dev]! : 0
      if (seq > confirmed) total += seq - confirmed
    }
    return total
  }
  return deviceId && Object.hasOwn(localClock, deviceId) ? localClock[deviceId]! : 0
}

function buildDevices(
  deviceId: string,
  hasGroup: boolean,
  ...clocks: Array<SyncClock | null | undefined>
): SyncDeviceInfo[] {
  const ids = new Set<string>()
  if (deviceId) ids.add(deviceId)
  if (hasGroup) {
    for (const clock of clocks) {
      if (!clock) continue
      for (const id of Object.keys(clock)) {
        if (id) ids.add(id)
      }
    }
  }
  return [...ids]
    .sort((a, b) => {
      if (a === deviceId) return -1
      if (b === deviceId) return 1
      return a < b ? -1 : a > b ? 1 : 0
    })
    .map((id) => ({ id, current: id === deviceId }))
}

function summarizeChanges(
  events: readonly SyncEvent[],
  includedIds?: ReadonlySet<string>,
): SyncPreviewSummary {
  const summary: SyncPreviewSummary = {
    total: 0,
    cards: 0,
    notes: 0,
    reviews: 0,
    sources: 0,
    decks: 0,
    plugins: 0,
    other: 0,
  }
  for (const event of events) {
    if (includedIds && !includedIds.has(event.id)) continue
    for (const change of event.changes) {
      summary.total += 1
      const store = change.store
      if (store === 'cards' || store === 'retired:cards') summary.cards += 1
      else if (store === 'notes' || store === 'retired:notes') summary.notes += 1
      else if (store === 'reviews' || store === 'retired:reviews') summary.reviews += 1
      else if (store === 'sources') summary.sources += 1
      else if (store === 'decks') summary.decks += 1
      else if (store.startsWith('values:')) summary.plugins += 1
      else summary.other += 1
    }
  }
  return summary
}

function formatAppliedMessage(summary: SyncPreviewSummary): string {
  if (summary.total <= 0) return '同步更新已合入学习库。'
  const parts: string[] = []
  if (summary.cards) parts.push(t('{count} 张卡片', { count: summary.cards }))
  if (summary.notes) parts.push(t('{count} 条笔记', { count: summary.notes }))
  if (summary.reviews) parts.push(t('{count} 次评分', { count: summary.reviews }))
  if (summary.sources) parts.push(t('{count} 份材料', { count: summary.sources }))
  if (summary.decks) parts.push(t('{count} 个卡组', { count: summary.decks }))
  if (summary.plugins) parts.push(t('{count} 项插件数据', { count: summary.plugins }))
  if (summary.other) parts.push(t('{count} 项其他更改', { count: summary.other }))
  if (!parts.length) return t('已合入 {count} 项更新', { count: summary.total })
  return t('已合入 {count} 项更新：{detail}', {
    count: summary.total,
    detail: parts.join(' · '),
  })
}

function combineMessages(...parts: Array<string | null | undefined>): string | null {
  const active = parts.filter((part): part is string => Boolean(part))
  if (!active.length) return null
  if (active.length === 1) return active[0]!
  return active.map((part) => t(part)).join('\n')
}

function recordTimestamp(value: unknown): string | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  for (const key of ['updatedAt', 'reviewedAt', 'submittedAt', 'createdAt']) {
    const candidate = record[key]
    if (typeof candidate === 'string' && candidate.trim()) return candidate
  }
  return undefined
}

/** Redact exceptions by translating known codes; never echo transport, token, or invitation payloads. */
export function syncErrorMessage(issue: unknown): string {
  const code = typeof issue === 'string' ? issue : issue instanceof Error ? issue.message : ''
  const messages: Record<string, string> = {
    'sync-cancelled': '同步已取消，已接收的更新仍保留。',
    'sync-preview-stale': '学习库已变化，请重新预览合入。',
    'sync-already-grouped': '当前学习库已加入其他同步组，请先退出后再加入新组。',
    'sync-invalid-invitation': '同步邀请无效，请检查内容或重新生成。',
    'sync-relay-required': '请先填写并保存公网中继地址。',
    'sync-invalid-relay-url':
      '请输入有效的 HTTPS 中继地址（本机调试仅允许 http://localhost、127.0.0.1 或 [::1]）。',
    'sync-invalid-token': '访问令牌格式无效，请检查是否包含空格或控制字符。',
    'sync-relay-unavailable': '公网中继服务不可用，请检查中继地址或稍后重试。',
    'sync-rate-limited': '中继请求过于频繁，请稍后重试。',
    'sync-protocol-incompatible': '中继协议版本不兼容，请更新客户端或中继服务。',
    'sync-incompatible': '中继协议版本不兼容，请更新客户端或中继服务。',
    'sync-unreachable': '无法连接公网中继，请检查中继地址和网络连接。',
    'sync-disconnected': '与中继的连接已断开，已收到的更新保留，可以重新同步。',
    'sync-timeout': '连接中继超时，请检查网络或中继状态后重试。',
    'sync-authentication-failed': '中继认证失败，请检查访问令牌或同步组邀请。',
    'sync-decryption-failed': '端到端解密失败，同步组密钥不匹配或密文已被篡改。',
    'sync-equivocation': '中继检测到重复序号但内容不一致的冲突事件，已停止上传以保护同步日志。',
    'sync-wrong-group': '中继返回的同步组标识不匹配，已停止同步。',
    'sync-crypto-error': '本机加密操作失败，同步未继续。',
    'sync-identity-error': '本机同步身份异常，请检查应用数据目录。',
    'sync-storage-error': '无法读写本机同步凭据，请检查应用数据目录权限。',
    'sync-message-limit': '中继消息体积超出上限，未继续传输。',
    'sync-invalid-message': '中继返回的数据格式无效，请检查中继兼容性。',
    'sync-paused': '同步已暂停，请恢复后重试。',
    'sync-disk-full': '磁盘空间不足，已接收的分块保留，请释放空间后重试。',
    'sync-hash-mismatch': '附件校验失败，未合入学习库，请重新同步。',
    'sync-object-conflict': '同一附件标识的内容不同，已停止合入以保留原有内容。',
    'sync-object-incomplete': '所需附件尚未传输完成，请继续同步。',
    'sync-object-limit': '附件超过传输上限，原数据和待处理更新均保留。',
    'sync-batch-limit':
      '单次合入最多处理 10 万条更新、10 万项变更和 64 MiB；本次未合入，待处理更新保留。',
    'sync-dependency-missing': '部分更新缺少前序记录，请继续同步以补齐缺失记录。',
    'sync-conflict-blocked': '请先处理冲突，再确认合入。',
    'sync-structure-conflict': '关联记录存在冲突，当前无法合入；双方版本仍保留。',
    'sync-object-missing': '所需附件尚未传输完成，请继续同步。',
    'sync-not-enabled': '请先创建或加入同步组，并配置公网中继地址。',
    'sync-study-active': '请先结束当前学习或编辑，再合入同步更新。',
    'sync-workspace-changed': '学习库已切换，请重新打开同步设置。',
  }
  return messages[code] ?? '同步操作未完成，请检查中继配置和待处理状态后重试。'
}

export function createSyncController(
  options: DeviceSyncOptions & { request: SyncRequest },
): ManagedDeviceSyncController {
  const data = shallowRef<SyncUiState>({
    ...emptySyncUiState(),
    available: true,
    autoApply: readAutoApply(options.scope),
  })
  let alive = true,
    epoch = 0,
    active = false,
    refreshing = false
  let committing = false
  let closing: Promise<void> | undefined
  let activeTask: Promise<void> | undefined
  let refreshTask: Promise<void> | undefined
  let stagedToken = ''
  let lastRelayClock: SyncClock | null = null
  let loadedGroupId: string | null = null
  let preview:
    | {
        source: SyncSnapshot
        revision: number
        clock: SyncClock
        groupId: string
        events: SyncEvent[]
        plan: SyncPlan
      }
    | undefined
  let choices: Record<string, SyncChoice> = Object.create(null)
  const state = computed(() => ({
    ...data.value,
    available: alive && options.current(),
    blockedReason: options.blockedReason(),
  }))
  const update = (patch: Partial<SyncUiState>) => {
    data.value = { ...data.value, ...patch }
  }
  function current(generation: number) {
    if (!alive || generation !== epoch || !options.current()) throw cancelled()
  }
  function request(generation: number): SyncRequest {
    return async (method, payload = {}) => {
      current(generation)
      const result = await options.request(method, payload)
      current(generation)
      return result
    }
  }
  function clearPreview() {
    preview = undefined
    choices = Object.create(null)
    update({
      preview: null,
      previewSummary: null,
      conflicts: [],
      unresolvedConflictCount: 0,
      autoApplyPending: false,
    })
  }
  async function status(call: SyncRequest) {
    const result = statusSchema.parse(await call('status'))
    const { transport, journal } = result
    const localClock = parseSyncClock(journal.clock)
    const localReceivedClock = journal.receivedClock
      ? parseSyncClock(journal.receivedClock)
      : undefined
    if (data.value.groupId && data.value.groupId !== journal.groupId) {
      clearPreview()
      stagedToken = ''
      lastRelayClock = null
      loadedGroupId = null
      update({ invite: null, lastSyncedAt: null })
    }
    const hasGroup = Boolean(journal.groupId)
    let lastSyncedAt = data.value.lastSyncedAt ?? null
    if (hasGroup && journal.groupId && loadedGroupId !== journal.groupId) {
      loadedGroupId = journal.groupId
      lastSyncedAt = readLastSyncedAt(options.scope, journal.groupId)
      lastRelayClock = readRelayClock(options.scope, journal.groupId)
    } else if (!hasGroup) {
      loadedGroupId = null
      lastRelayClock = null
      lastSyncedAt = null
    }
    update({
      deviceId: transport.deviceId,
      enabled: transport.enabled,
      paused: transport.paused,
      groupId: journal.groupId,
      relayUrl: hasGroup ? (transport.relayUrl ?? '') : (transport.relayUrl ?? data.value.relayUrl),
      hasAccessToken: hasGroup
        ? transport.hasAccessToken
        : transport.hasAccessToken || Boolean(stagedToken),
      pending: journal.pending,
      outgoingCount: computeOutgoingCount(localClock, transport.deviceId, lastRelayClock, hasGroup),
      lastSyncedAt,
      devices: buildDevices(
        transport.deviceId,
        hasGroup,
        localClock,
        localReceivedClock,
        lastRelayClock,
      ),
    })
    return result
  }
  async function snapshot(call: SyncRequest) {
    const raw = snapshotSchema.parse(await call('snapshot'))
    validateSyncSnapshot(raw.snapshot as SyncSnapshot)
    return {
      source: raw.snapshot as SyncSnapshot,
      revision: raw.revision,
      clock: parseSyncClock(raw.status.clock),
      groupId: raw.status.groupId,
    }
  }
  async function events(
    call: SyncRequest,
    clock: SyncClock,
    groupId: string,
  ): Promise<SyncEvent[]> {
    const cursor = { ...clock },
      collected: SyncEvent[] = []
    let bytes = 0,
      changes = 0
    while (true) {
      const batch = parseSyncEvents(
        await call('journal/list', { clock: cursor, limit: 128 }),
        groupId,
      )
      if (!batch.length) return parseSyncEvents(collected, groupId)
      for (const event of batch) {
        if (event.sequence <= (cursor[event.deviceId] ?? 0)) throw invalid()
        cursor[event.deviceId] = event.sequence
        bytes += new TextEncoder().encode(canonicalSyncValue(event)).byteLength
        changes += event.changes.length
        if (bytes > SYNC_LIMITS.bytes || changes > SYNC_LIMITS.changes)
          throw new Error('sync-batch-limit')
      }
      collected.push(...batch)
      if (collected.length > SYNC_LIMITS.events) throw new Error('sync-batch-limit')
    }
  }
  function showPlan(plan: SyncPlan, changedChoices = false, notice?: string | null) {
    const visibleConflicts = plan.conflicts.filter((entry) => !entry.supersededBy)
    const unresolvedConflictCount = visibleConflicts.filter(
      (entry) => !entry.resolvable || !entry.choice,
    ).length
    const applied = new Set(plan.appliedIds)
    const eventById = new Map((preview?.events ?? []).map((event) => [event.id, event]))
    const unwrap = (entry: unknown) => {
      const envelope = entry as { present: boolean; value?: unknown }
      return envelope.present ? envelope.value : undefined
    }
    const summary =
      plan.blocked || !plan.appliedIds.length
        ? null
        : summarizeChanges(preview?.events ?? [], applied)
    const items: SyncConflictItem[] = visibleConflicts.map((entry) => {
      const baseValue = unwrap(entry.base)
      const localValue = unwrap(entry.local)
      const remoteValue = unwrap(entry.remote)
      const isStructure = entry.kind === 'structure' || entry.store === 'library'
      const causeEvent = !isStructure ? eventById.get(entry.eventId) : undefined
      const causeChange = causeEvent?.changes.find(
        (change) =>
          (change.store === entry.store && change.id === entry.recordId) ||
          (entry.store === 'retired:cards' &&
            change.store === 'cards' &&
            change.id === entry.recordId),
      )
      const localRow =
        !isStructure && preview
          ? syncRow(preview.source, entry.store, entry.recordId)?.value
          : undefined
      const localUpdatedAt = !isStructure
        ? (recordTimestamp(localValue) ?? recordTimestamp(localRow))
        : undefined
      const remoteUpdatedAt = !isStructure
        ? (recordTimestamp(remoteValue) ?? recordTimestamp(causeChange?.after))
        : undefined
      const remoteDeviceId = !isStructure ? causeEvent?.deviceId : undefined
      const previewCtx = !isStructure
        ? buildConflictPreviews(
            entry,
            localValue,
            remoteValue,
            preview?.source,
            plan.proposedSnapshot,
            causeChange?.after,
          )
        : undefined
      return {
        id: entry.id,
        store: entry.store,
        recordId: entry.recordId,
        label: conflictLabel(entry, plan.proposedSnapshot),
        fields: entry.path ? [entry.path] : [],
        kind: entry.kind,
        resolvable: entry.resolvable,
        base: baseValue,
        local: localValue,
        remote: remoteValue,
        choice: entry.choice ?? null,
        ...(previewCtx?.format ? { format: previewCtx.format } : {}),
        ...(previewCtx?.contextPreview ? { contextPreview: previewCtx.contextPreview } : {}),
        ...(previewCtx?.localPreview ? { localPreview: previewCtx.localPreview } : {}),
        ...(previewCtx?.remotePreview ? { remotePreview: previewCtx.remotePreview } : {}),
        ...(remoteDeviceId ? { remoteDeviceId } : {}),
        ...(localUpdatedAt ? { localUpdatedAt } : {}),
        ...(remoteUpdatedAt ? { remoteUpdatedAt } : {}),
        ...(entry.affectedRecords?.length ? { affectedRecords: entry.affectedRecords } : {}),
      }
    })
    update({
      conflicts: items,
      unresolvedConflictCount,
      preview: summary ? { changes: summary.total, events: plan.appliedIds.length } : null,
      previewSummary: summary,
      message: combineMessages(
        notice,
        changedChoices ? '关联冲突已变化，请重新检查剩余的版本选择。' : null,
        plan.pending.length ? syncErrorMessage('sync-dependency-missing') : null,
      ),
    })
  }
  function planWithChoices(input: SyncPlanInput) {
    try {
      return { plan: planSync(input, choices), changedChoices: false }
    } catch (issue) {
      if (!(issue instanceof Error) || issue.message !== 'sync-stale-choice') throw issue
    }
    const previous = choices
    const retained: Record<string, SyncChoice> = Object.create(null)
    let plan = planSync(input)
    // A choice can change a later conflict on the same record. Rebuild in causal order,
    // retaining only choices whose exact alternatives still exist after earlier choices.
    while (true) {
      const next = plan.conflicts.find(
        (entry) =>
          entry.resolvable &&
          !entry.supersededBy &&
          Object.hasOwn(previous, entry.id) &&
          !Object.hasOwn(retained, entry.id),
      )
      if (!next) break
      retained[next.id] = previous[next.id]!
      plan = planSync(input, retained)
    }
    choices = retained
    return { plan, changedChoices: Object.keys(retained).length !== Object.keys(previous).length }
  }
  function conflictLabel(entry: SyncConflict, next: SyncSnapshot): string {
    if (entry.store === 'library' || entry.kind === 'structure') return '关联记录存在冲突'
    const row = (store: string, id: string) => {
      const value = (syncRow(next, store, id) ?? (preview && syncRow(preview.source, store, id)))
        ?.value
      return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined
    }
    let value = row(entry.store, entry.recordId)
    if (typeof value?.practiceId === 'string') value = row('practices', value.practiceId) ?? value
    if (typeof value?.cardId === 'string')
      value = row('cards', value.cardId) ?? row('retired:cards', value.cardId) ?? value
    if (typeof value?.noteId === 'string')
      value = row('notes', value.noteId) ?? row('retired:notes', value.noteId) ?? value
    const title = [value?.front, value?.title, value?.name].find(
      (item): item is string => typeof item === 'string' && !!item.trim(),
    )
    if (!title)
      return entry.store.startsWith('values:')
        ? entry.recordId.slice(0, 80)
        : entry.recordId.slice(0, 12)
    const text = title
      .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
      .replace(/<[^>]+>/g, '')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\{\{c\d+::([^}:]*)(?:::[^}]*)?\}\}/g, '$1')
      .replace(/[`*_#~>|]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
    return text.length > 80 ? `${text.slice(0, 80)}…` : text || entry.recordId.slice(0, 12)
  }
  function asRecordObject(value: unknown): Record<string, unknown> | undefined {
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : undefined
  }
  function buildRecordPreview(
    store: string,
    recordId: string,
    primary: SyncSnapshot | undefined,
    fallback: SyncSnapshot | undefined,
    override?: unknown,
  ): SyncConflictRecordPreview | undefined {
    const lookup = (targetStore: string, id: string): Record<string, unknown> | undefined =>
      asRecordObject(
        (primary && syncRow(primary, targetStore, id)?.value) ??
          (fallback && syncRow(fallback, targetStore, id)?.value),
      )
    const deckName = (deckId: unknown): string | undefined => {
      if (typeof deckId !== 'string' || !deckId) return undefined
      const deck = lookup('decks', deckId)
      return typeof deck?.name === 'string' && deck.name.trim() ? deck.name : undefined
    }
    const stringList = (value: unknown): string[] | undefined =>
      Array.isArray(value)
        ? value.filter((item): item is string => typeof item === 'string')
        : undefined
    const toNotePreview = (
      noteObj: Record<string, unknown> | undefined,
      kind: 'card' | 'note',
      cardObj?: Record<string, unknown>,
    ): SyncConflictRecordPreview | undefined => {
      if (!noteObj) return undefined
      if (typeof noteObj.front !== 'string' && typeof noteObj.back !== 'string') return undefined
      const format: 'plain' | 'markdown' = noteObj.format === 'plain' ? 'plain' : 'markdown'
      const rawType = noteObj.type
      const type: 'basic' | 'reversed' | 'cloze' | 'plugin' =
        rawType === 'reversed' || rawType === 'cloze' || rawType === 'plugin' ? rawType : 'basic'
      let front = typeof noteObj.front === 'string' ? noteObj.front : ''
      let back = typeof noteObj.back === 'string' ? noteObj.back : ''
      let frontMedia = stringList(noteObj.frontMedia)
      let backMedia = stringList(noteObj.backMedia)
      const variant = typeof cardObj?.variant === 'string' ? cardObj.variant : undefined
      if (kind === 'card' && cardObj && variant) {
        try {
          const rendered = renderCard(cardObj as unknown as Card, {
            ...(noteObj as unknown as Note),
            front,
            back,
            type,
            format,
            tags: stringList(noteObj.tags) ?? [],
            frontMedia: frontMedia ?? [],
            backMedia: backMedia ?? [],
          })
          front = rendered.front
          back = rendered.back
          frontMedia = rendered.frontMedia
          backMedia = rendered.backMedia
        } catch {
          // Keep raw note fields when a partial/legacy record cannot be rendered via renderCard.
        }
      }
      return {
        kind,
        front,
        back,
        format,
        type,
        ...(variant ? { variant } : {}),
        ...(deckName(noteObj.deckId) ? { deckName: deckName(noteObj.deckId) } : {}),
        ...(stringList(noteObj.tags)?.length ? { tags: stringList(noteObj.tags) } : {}),
        ...(frontMedia?.length ? { frontMedia } : {}),
        ...(backMedia?.length ? { backMedia } : {}),
        ...(Array.isArray(noteObj.inlineMedia) && noteObj.inlineMedia.length
          ? { inlineMedia: noteObj.inlineMedia as InlineMedia }
          : {}),
      }
    }

    if (store === 'cards' || store === 'retired:cards') {
      const cardObj =
        override !== undefined
          ? asRecordObject(override)
          : (lookup(store, recordId) ??
            lookup('cards', recordId) ??
            lookup('retired:cards', recordId))
      const noteId = typeof cardObj?.noteId === 'string' ? cardObj.noteId : ''
      const noteObj = noteId
        ? (lookup('notes', noteId) ?? lookup('retired:notes', noteId))
        : undefined
      return toNotePreview(noteObj, 'card', cardObj)
    }
    if (store === 'notes' || store === 'retired:notes') {
      const noteObj =
        override !== undefined
          ? asRecordObject(override)
          : (lookup(store, recordId) ??
            lookup('notes', recordId) ??
            lookup('retired:notes', recordId))
      return toNotePreview(noteObj, 'note')
    }
    if (store === 'sources') {
      const sourceObj =
        override !== undefined ? asRecordObject(override) : lookup('sources', recordId)
      if (!sourceObj) return undefined
      const title = typeof sourceObj.title === 'string' ? sourceObj.title : ''
      const content = typeof sourceObj.content === 'string' ? sourceObj.content : ''
      if (!title && !content) return undefined
      return {
        kind: 'source',
        title,
        content,
        format: sourceObj.format === 'plain' ? 'plain' : 'markdown',
      }
    }
    return undefined
  }
  function buildConflictPreviews(
    entry: SyncConflict,
    localValue: unknown,
    remoteValue: unknown,
    localSnap: SyncSnapshot | undefined,
    proposedSnap: SyncSnapshot,
    causeAfter: unknown,
  ): {
    format?: 'plain' | 'markdown'
    contextPreview?: SyncConflictRecordPreview
    localPreview?: SyncConflictRecordPreview
    remotePreview?: SyncConflictRecordPreview
  } {
    const contextPreview = buildRecordPreview(entry.store, entry.recordId, proposedSnap, localSnap)
    const isWholeRecord = !entry.path
    let localOverride: unknown
    let remoteOverride: unknown
    if (isWholeRecord) {
      localOverride = localValue
      remoteOverride = remoteValue
    } else if (
      entry.store === 'notes' ||
      entry.store === 'retired:notes' ||
      entry.store === 'sources'
    ) {
      const localBase = asRecordObject(
        localSnap ? syncRow(localSnap, entry.store, entry.recordId)?.value : undefined,
      )
      const remoteBase =
        asRecordObject(causeAfter) ??
        asRecordObject(syncRow(proposedSnap, entry.store, entry.recordId)?.value)
      if (localBase) localOverride = { ...localBase, [entry.path]: localValue }
      if (remoteBase) remoteOverride = { ...remoteBase, [entry.path]: remoteValue }
    }
    const localPreview =
      localOverride !== undefined
        ? buildRecordPreview(entry.store, entry.recordId, localSnap, proposedSnap, localOverride)
        : undefined
    const remotePreview =
      remoteOverride !== undefined
        ? buildRecordPreview(entry.store, entry.recordId, proposedSnap, localSnap, remoteOverride)
        : undefined
    const format = contextPreview?.format ?? localPreview?.format ?? remotePreview?.format
    return { format, contextPreview, localPreview, remotePreview }
  }
  async function buildPreview(call: SyncRequest) {
    preview = undefined
    update({
      stage: 'planning',
      progress: null,
      preview: null,
      previewSummary: null,
      conflicts: [],
      unresolvedConflictCount: 0,
    })
    const base = await snapshot(call)
    if (!base.groupId) throw new Error('sync-not-enabled')
    const pending = await events(call, base.clock, base.groupId)
    const check = await snapshot(call)
    if (
      check.groupId !== base.groupId ||
      check.revision !== base.revision ||
      !sameSyncValue(check.clock, base.clock)
    )
      throw new Error('sync-preview-stale')
    const input = {
      snapshot: base.source,
      events: pending,
      appliedClock: base.clock,
      groupId: base.groupId,
    }
    const { plan, changedChoices } = planWithChoices(input)
    preview = { ...base, groupId: base.groupId, events: pending, plan }
    showPlan(plan, changedChoices)
  }
  async function rebuildPreviewPreservingChoices(
    call: SyncRequest,
    latest: {
      source: SyncSnapshot
      revision: number
      clock: SyncClock
      groupId: string | null
    },
  ) {
    if (!latest.groupId) {
      clearPreview()
      throw new Error('sync-not-enabled')
    }
    update({ stage: 'planning', progress: null, autoApplyPending: false })
    const pendingEvents = await events(call, latest.clock, latest.groupId)
    const check = await snapshot(call)
    if (check.groupId !== latest.groupId) {
      clearPreview()
      throw new Error('sync-preview-stale')
    }
    if (check.revision !== latest.revision || !sameSyncValue(check.clock, latest.clock)) {
      preview = undefined
      update({
        stage: 'idle',
        progress: null,
        preview: null,
        previewSummary: null,
        autoApplyPending: false,
      })
      throw new Error('sync-preview-stale')
    }
    const input: SyncPlanInput = {
      snapshot: latest.source,
      events: pendingEvents,
      appliedClock: latest.clock,
      groupId: latest.groupId,
    }
    const { plan, changedChoices } = planWithChoices(input)
    preview = { ...latest, groupId: latest.groupId, events: pendingEvents, plan }
    showPlan(plan, changedChoices, '学习库刚有变化，已重新核对')
  }
  async function pushEventsToRelay(
    call: SyncRequest,
    groupId: string,
    localClock: SyncClock,
  ): Promise<SyncClock> {
    update({ stage: 'uploading', progress: null })
    const relay = relayStatusSchema.parse(await call('relay/status'))
    if (relay.groupId !== groupId) throw new Error('sync-wrong-group')
    const cursor = parseSyncClock(relay.receivedClock)
    lastRelayClock = { ...cursor }
    saveRelayClock(options.scope, groupId, lastRelayClock)
    let totalToPush = 0
    for (const [dev, seq] of Object.entries(localClock)) {
      const confirmed = Object.hasOwn(cursor, dev) ? cursor[dev]! : 0
      if (seq > confirmed) totalToPush += seq - confirmed
    }
    let pushed = 0
    update({
      stage: 'uploading',
      progress: totalToPush > 0 ? { done: 0, total: totalToPush } : null,
      outgoingCount: totalToPush,
    })
    let limit = 128
    while (true) {
      const batch = parseSyncEvents(await call('journal/list', { clock: cursor, limit }), groupId)
      if (!batch.length) return lastRelayClock ?? cursor
      try {
        const response = z
          .object({ receivedClock: z.unknown() })
          .parse(await call('relay/events/push', { events: batch }))
        const confirmed = parseSyncClock(response.receivedClock)
        lastRelayClock = mergeClocks(lastRelayClock, confirmed)
        saveRelayClock(options.scope, groupId, lastRelayClock)
      } catch (issue) {
        if (issue instanceof Error && issue.message === 'sync-message-limit' && batch.length > 1) {
          limit = Math.max(1, Math.floor(Math.min(limit, batch.length) / 2))
          continue
        }
        throw issue
      }
      for (const event of batch) {
        if (event.sequence <= (cursor[event.deviceId] ?? 0)) throw invalid()
        cursor[event.deviceId] = event.sequence
      }
      pushed += batch.length
      const total = Math.max(totalToPush, pushed)
      update({
        stage: 'uploading',
        progress: { done: pushed, total },
        outgoingCount: computeOutgoingCount(localClock, data.value.deviceId, lastRelayClock, true),
      })
    }
  }
  async function pushObjectsToRelay(call: SyncRequest) {
    update({ stage: 'uploading-attachments', progress: null })
    const { objects } = inventorySchema.parse(await call('objects/info'))
    if (!objects.length) return
    const relayInventory = relayInventorySchema.parse(await call('relay/objects/list'))
    const completeOnRelay = new Set(
      relayInventory.objects
        .filter((entry) => entry.complete)
        .map((entry) => `${entry.kind}\0${entry.id}\0${entry.mime}\0${entry.hash}\0${entry.size}`),
    )
    const pendingObjects = objects.filter((object) => {
      const key = `${object.kind}\0${object.id}\0${object.mime}\0${object.hash}\0${object.size}`
      return !completeOnRelay.has(key)
    })
    if (!pendingObjects.length) return
    const chunkCount = (size: number) => Math.max(1, Math.ceil(size / CHUNK_BYTES))
    const total = pendingObjects.reduce((sum, object) => sum + chunkCount(object.size), 0)
    let done = 0
    update({ stage: 'uploading-attachments', progress: { done, total } })
    for (const object of pendingObjects) {
      const objChunks = chunkCount(object.size)
      const progress = progressSchema.parse(await call('relay/objects/init', { object }))
      if (progress.complete) {
        done += objChunks
        update({ stage: 'uploading-attachments', progress: { done: Math.min(done, total), total } })
        continue
      }
      const received = new Set(progress.received)
      if (object.size === 0) {
        const finished = z
          .object({ complete: z.literal(true) })
          .parse(await call('relay/objects/finish', { object }))
        if (!finished.complete) throw invalid()
        done += 1
        update({ stage: 'uploading-attachments', progress: { done: Math.min(done, total), total } })
        continue
      }
      for (let index = 0; index * CHUNK_BYTES < object.size; index++) {
        if (received.has(index)) {
          done += 1
          update({
            stage: 'uploading-attachments',
            progress: { done: Math.min(done, total), total },
          })
          continue
        }
        const offset = index * CHUNK_BYTES
        const chunk = chunkSchema.parse(await call('objects/read', { object, offset }))
        if (chunk.offset !== offset) throw invalid()
        progressSchema.parse(await call('relay/objects/write', { object, ...chunk }))
        done += 1
        update({ stage: 'uploading-attachments', progress: { done: Math.min(done, total), total } })
      }
      const finished = z
        .object({ complete: z.literal(true) })
        .parse(await call('relay/objects/finish', { object }))
      if (!finished.complete) throw invalid()
    }
  }
  async function pullEventsFromRelay(call: SyncRequest, groupId: string, relayClock: SyncClock) {
    const local = journalSchema.parse(await call('journal/status'))
    if (local.groupId !== groupId) throw new Error('sync-workspace-changed')
    // This traversal cursor never becomes the applied frontier. The receiver acknowledges only contiguous receipt.
    const cursor = parseSyncClock(local.receivedClock ?? {})
    let expectedTotal = 0
    for (const [dev, seq] of Object.entries(relayClock)) {
      const received = Object.hasOwn(cursor, dev) ? cursor[dev]! : 0
      if (seq > received) expectedTotal += seq - received
    }
    let pulled = 0
    update({
      stage: 'downloading',
      progress: expectedTotal > 0 ? { done: 0, total: expectedTotal } : null,
    })
    let limit = 128
    while (true) {
      let batch: SyncEvent[]
      try {
        batch = parseSyncEvents(await call('relay/events/pull', { clock: cursor, limit }), groupId)
      } catch (issue) {
        if (issue instanceof Error && issue.message === 'sync-message-limit' && limit > 1) {
          limit = Math.max(1, Math.floor(limit / 2))
          continue
        }
        throw issue
      }
      if (!batch.length) return
      const response = z
        .object({ receivedClock: z.unknown() })
        .parse(await call('journal/receive', { events: batch }))
      parseSyncClock(response.receivedClock)
      for (const event of batch) {
        if (event.sequence <= (cursor[event.deviceId] ?? 0)) throw invalid()
        cursor[event.deviceId] = event.sequence
      }
      pulled += batch.length
      const total = Math.max(expectedTotal, pulled)
      update({ stage: 'downloading', progress: { done: pulled, total } })
    }
  }
  async function pullObjectsFromRelay(call: SyncRequest) {
    update({ stage: 'downloading-attachments', progress: null })
    const { objects } = relayInventorySchema.parse(await call('relay/objects/list'))
    const completeEntries = objects.filter((entry) => entry.complete)
    if (!completeEntries.length) return
    const toDownload: Array<{
      object: { kind: 'media' | 'document'; id: string; mime: string; hash: string; size: number }
      received: Set<number>
    }> = []
    for (const entry of completeEntries) {
      const object = {
        kind: entry.kind,
        id: entry.id,
        mime: entry.mime,
        hash: entry.hash,
        size: entry.size,
      }
      const progress = progressSchema.parse(await call('objects/info', { object }))
      if (progress.complete) continue
      toDownload.push({ object, received: new Set(progress.received) })
    }
    if (!toDownload.length) return
    const chunkCount = (size: number) => Math.max(1, Math.ceil(size / CHUNK_BYTES))
    const total = toDownload.reduce((sum, item) => sum + chunkCount(item.object.size), 0)
    let done = 0
    update({ stage: 'downloading-attachments', progress: { done, total } })
    for (const { object, received } of toDownload) {
      if (object.size === 0) {
        const finished = z
          .object({ complete: z.literal(true) })
          .parse(await call('objects/finish', { object }))
        if (!finished.complete) throw invalid()
        done += 1
        update({
          stage: 'downloading-attachments',
          progress: { done: Math.min(done, total), total },
        })
        continue
      }
      for (let index = 0; index * CHUNK_BYTES < object.size; index++) {
        if (received.has(index)) {
          done += 1
          update({
            stage: 'downloading-attachments',
            progress: { done: Math.min(done, total), total },
          })
          continue
        }
        const offset = index * CHUNK_BYTES
        const chunk = chunkSchema.parse(await call('relay/objects/read', { object, offset }))
        if (chunk.offset !== offset) throw invalid()
        progressSchema.parse(await call('objects/write', { object, ...chunk }))
        done += 1
        update({
          stage: 'downloading-attachments',
          progress: { done: Math.min(done, total), total },
        })
      }
      const finished = z
        .object({ complete: z.literal(true) })
        .parse(await call('objects/finish', { object }))
      if (!finished.complete) throw invalid()
    }
  }
  function receivedUpdateCount(
    built: NonNullable<typeof preview>,
    fallbackPending: number,
  ): number {
    if (!built.plan.blocked && built.plan.appliedIds.length > 0) {
      const summary = summarizeChanges(built.events, new Set(built.plan.appliedIds))
      return summary.total > 0 ? summary.total : built.plan.appliedIds.length
    }
    const waitingIds = new Set(built.plan.pending.map((entry) => entry.eventId))
    const candidateChanges = built.events
      .filter((event) => !waitingIds.has(event.id))
      .reduce((sum, event) => sum + event.changes.length, 0)
    return candidateChanges > 0 ? candidateChanges : fallbackPending || built.events.length
  }
  async function exchange(call: SyncRequest, generation: number) {
    clearPreview()
    const currentStatus = await status(call)
    const groupId = currentStatus.journal.groupId
    if (!groupId || !currentStatus.transport.enabled) throw new Error('sync-not-enabled')
    if (currentStatus.transport.paused) throw new Error('sync-paused')
    if (!currentStatus.transport.relayUrl) throw new Error('sync-relay-required')
    const localClock = parseSyncClock(currentStatus.journal.clock)
    const relayClockAfterPush = await pushEventsToRelay(call, groupId, localClock)
    await pushObjectsToRelay(call)
    await pullEventsFromRelay(call, groupId, relayClockAfterPush)
    await pullObjectsFromRelay(call)

    const syncedAt = new Date().toISOString()
    safeWriteSetting(lastSyncedAtKey(options.scope, groupId), syncedAt)
    update({ lastSyncedAt: syncedAt })

    const afterStatus = await status(call)
    if (afterStatus.journal.pending === 0) {
      update({ stage: 'idle', progress: null, autoApplyPending: false, message: '已是最新' })
      return
    }

    await buildPreview(call)
    const built = preview
    if (!built) {
      update({ stage: 'idle', progress: null, autoApplyPending: false, message: '已是最新' })
      return
    }

    const unresolved = built.plan.conflicts.filter(
      (entry) => !entry.supersededBy && (!entry.resolvable || !entry.choice),
    ).length
    if (!built.plan.blocked && built.plan.appliedIds.length === 0) {
      if (built.plan.pending.length === 0) {
        update({ stage: 'idle', progress: null, autoApplyPending: false, message: '已是最新' })
      }
      return
    }

    if (data.value.autoApply && unresolved === 0 && !built.plan.blocked) {
      if (!options.blockedReason()) {
        await apply(call, generation, { auto: true })
        return
      }
      const count = receivedUpdateCount(built, afterStatus.journal.pending)
      update({
        stage: 'idle',
        progress: null,
        autoApplyPending: true,
        message: combineMessages(
          t('收到 {count} 项更新', { count }),
          built.plan.pending.length ? syncErrorMessage('sync-dependency-missing') : null,
        ),
      })
      return
    }

    const count = receivedUpdateCount(built, afterStatus.journal.pending)
    update({
      stage: 'idle',
      progress: null,
      autoApplyPending: false,
      message: combineMessages(
        t('收到 {count} 项更新', { count }),
        built.plan.pending.length ? syncErrorMessage('sync-dependency-missing') : null,
      ),
    })
  }
  async function documentBodies(call: SyncRequest, next: SyncSnapshot) {
    const required = new Set(
      Object.values(next.retired.documents ?? {}).map(
        (row) => (row.value as { hash: string }).hash,
      ),
    )
    const result: Record<string, string> = Object.create(null)
    const media = [
      ...Object.values(next.records.media ?? {}),
      ...Object.values(next.retired.media ?? {}),
    ].map((row) => row.value as { id: string; type: string; size: number })
    if (!required.size && !media.length) return result
    const inventory = inventorySchema.parse(
      await call('objects/info', { includeStaged: true }),
    ).objects
    const assets = new Map(
      inventory.filter((entry) => entry.kind === 'media').map((entry) => [entry.id, entry]),
    )
    for (const expected of media) {
      const object = assets.get(expected.id)
      if (
        !object ||
        object.mime !== expected.type ||
        object.size !== expected.size ||
        !progressSchema.parse(await call('objects/info', { object })).complete
      )
        throw new Error('sync-object-missing')
    }
    const documents = new Map(
      inventory.filter((entry) => entry.kind === 'document').map((entry) => [entry.hash, entry]),
    )
    for (const hash of required) {
      const object = documents.get(hash)
      if (!object) throw new Error('sync-object-missing')
      if (object.size > SYNC_LIMITS.bytes) throw new Error('sync-batch-limit')
      const decoder = new TextDecoder('utf-8', { fatal: true })
      let text = ''
      for (let offset = 0; offset < object.size; offset += CHUNK_BYTES) {
        const chunk = chunkSchema.parse(await call('objects/read', { object, offset }))
        if (chunk.offset !== offset) throw invalid()
        const bytes = Uint8Array.from(atob(chunk.data), (character) => character.charCodeAt(0))
        text += decoder.decode(bytes, { stream: true })
      }
      result[hash] = text + decoder.decode()
    }
    return result
  }
  function changedValues(before: SyncSnapshot, after: SyncSnapshot): SyncCommit['values'] {
    const result: SyncCommit['values'] = Object.create(null)
    for (const namespace of new Set([
      ...Object.keys(before.values),
      ...Object.keys(after.values),
    ])) {
      const left = before.values[namespace] ?? {},
        right = after.values[namespace] ?? {}
      for (const id of new Set([...Object.keys(left), ...Object.keys(right)])) {
        const old = left[id]?.value ?? null,
          next = right[id]?.value ?? null
        if (!sameSyncValue(old, next)) (result[namespace] ??= Object.create(null))[id] = next
      }
    }
    return result
  }
  async function apply(
    call: SyncRequest,
    generation: number,
    opts: { auto?: boolean } = {},
  ): Promise<boolean> {
    if (options.blockedReason()) {
      if (opts.auto) {
        update({ stage: 'idle', progress: null, autoApplyPending: true })
        return false
      }
      throw new Error('sync-study-active')
    }
    if (!preview) {
      await buildPreview(call)
    }
    const pending = preview
    if (!pending || pending.plan.blocked || !pending.plan.appliedIds.length)
      throw new Error('sync-conflict-blocked')
    update({ stage: 'applying', progress: null })
    const latest = await snapshot(call)
    if (latest.groupId !== pending.groupId) {
      clearPreview()
      throw new Error('sync-preview-stale')
    }
    if (latest.revision !== pending.revision || !sameSyncValue(latest.clock, pending.clock)) {
      await rebuildPreviewPreservingChoices(call, latest)
      return false
    }
    const appliedSummary = summarizeChanges(pending.events, new Set(pending.plan.appliedIds))
    const bodies = await documentBodies(call, pending.plan.snapshot)
    const retired = snapshotToRetired(pending.plan.snapshot, bodies)
    current(generation)
    if (options.blockedReason()) {
      if (opts.auto) {
        update({ stage: 'idle', progress: null, autoApplyPending: true })
        return false
      }
      throw new Error('sync-study-active')
    }
    committing = true
    try {
      await options.apply(
        options.scope,
        pending.revision,
        libraryFromSnapshot(pending.plan.snapshot),
        {
          retired,
          sync: {
            expectedClock: pending.clock,
            clock: pending.plan.clock,
            appliedIds: pending.plan.appliedIds,
            values: changedValues(pending.source, pending.plan.snapshot),
            resolutions: pending.plan.resolutionChanges,
            retiredMedia: Object.fromEntries(
              Object.entries(pending.plan.snapshot.retired.media ?? {}).map(([id, row]) => [
                id,
                row.value,
              ]),
            ),
          },
        },
      )
    } finally {
      committing = false
    }
    current(generation)
    clearPreview()
    update({
      stage: 'idle',
      progress: null,
      autoApplyPending: false,
      message: formatAppliedMessage(appliedSummary),
    })
    try {
      await options.afterApply?.()
    } catch {
      if (alive && generation === epoch && options.current())
        update({ error: '同步已合入，但插件设置暂未刷新，请重新打开学习库。' })
    }
    return true
  }
  async function execute(action: SyncAction, call: SyncRequest, generation: number) {
    switch (action.type) {
      case 'refresh':
        await status(call)
        return
      case 'start': {
        const relayUrl = isValidRelayUrl(data.value.relayUrl) ? data.value.relayUrl.trim() : ''
        const payload: Record<string, unknown> = {
          groupId: data.value.groupId ?? crypto.randomUUID(),
        }
        if (relayUrl) payload.relayUrl = relayUrl
        if (stagedToken) payload.accessToken = stagedToken
        await call('start', payload)
        stagedToken = ''
        update({
          message: relayUrl ? '同步组已创建。' : '同步组已创建，请填写并保存公网中继地址。',
        })
        break
      }
      case 'configure': {
        const relayUrl = action.relayUrl.trim()
        if (!isValidRelayUrl(relayUrl)) throw new Error('sync-invalid-relay-url')
        const accessToken = action.accessToken?.trim()
        if (data.value.groupId) {
          const payload: Record<string, unknown> = { relayUrl }
          if (action.clearAccessToken) payload.clearAccessToken = true
          else if (accessToken) payload.accessToken = accessToken
          await call('configure', payload)
          if (relayUrl !== data.value.relayUrl) {
            lastRelayClock = null
            safeWriteSetting(relayClockKey(options.scope, data.value.groupId), '')
          }
          update({ invite: null, message: '中继配置已保存。' })
        } else {
          const originChanged =
            Boolean(data.value.relayUrl) && !sameRelayOrigin(data.value.relayUrl, relayUrl)
          if (action.clearAccessToken) stagedToken = ''
          else if (accessToken) stagedToken = accessToken
          else if (originChanged) stagedToken = ''
          update({
            relayUrl,
            hasAccessToken: Boolean(stagedToken),
            invite: null,
            message: '中继配置已准备。可以创建同步组，或使用同步邀请加入。',
          })
          return
        }
        break
      }
      case 'check': {
        const payload: Record<string, unknown> = {}
        let targetUrl = data.value.relayUrl
        if (action.relayUrl !== undefined) {
          const relayUrl = action.relayUrl.trim()
          if (!relayUrl) throw new Error('sync-relay-required')
          if (!isValidRelayUrl(relayUrl)) throw new Error('sync-invalid-relay-url')
          payload.relayUrl = relayUrl
          targetUrl = relayUrl
        } else if (!data.value.groupId) {
          if (!data.value.relayUrl) throw new Error('sync-relay-required')
          payload.relayUrl = data.value.relayUrl
        }
        if (action.clearAccessToken) {
          payload.clearAccessToken = true
        } else if (action.accessToken !== undefined) {
          const token = action.accessToken.trim()
          if (token) payload.accessToken = token
        } else if (
          !data.value.groupId &&
          stagedToken &&
          (!action.relayUrl || targetUrl === data.value.relayUrl)
        ) {
          payload.accessToken = stagedToken
        }
        healthSchema.parse(await call('check', payload))
        update({ message: '中继连接正常，协议兼容。' })
        break
      }
      case 'join': {
        let invitation: unknown
        try {
          invitation = JSON.parse(action.invite)
        } catch {
          throw new Error('sync-invalid-invitation')
        }
        if (!invitation || typeof invitation !== 'object' || Array.isArray(invitation))
          throw new Error('sync-invalid-invitation')
        await call('join', {
          invitation,
          ...(action.clearPristineStarter ? { clearPristineStarter: true } : {}),
        })
        if (action.clearPristineStarter) {
          await options.afterJoin?.()
        }
        stagedToken = ''
        update({ message: '已加入同步组。现在可以立即同步。' })
        break
      }
      case 'invite':
        update({ invite: JSON.stringify(inviteSchema.parse(await call('invite'))) })
        break
      case 'leave': {
        const previousGroupId = data.value.groupId
        await call('leave')
        clearPreview()
        stagedToken = ''
        lastRelayClock = null
        loadedGroupId = null
        if (previousGroupId) {
          safeWriteSetting(lastSyncedAtKey(options.scope, previousGroupId), '')
          safeWriteSetting(relayClockKey(options.scope, previousGroupId), '')
        }
        update({
          invite: null,
          groupId: null,
          relayUrl: '',
          hasAccessToken: false,
          pending: 0,
          outgoingCount: 0,
          lastSyncedAt: null,
          devices: buildDevices(data.value.deviceId, false),
          autoApplyPending: false,
          message: '已退出同步组，学习内容和插件数据保留。',
        })
        break
      }
      case 'pause':
        await call('pause')
        update({ invite: null, autoApplyPending: false })
        break
      case 'resume':
        await call('resume')
        break
      case 'clearInvite':
        update({ invite: null })
        return
      case 'setAutoApply':
      case 'flushAutoApply':
        return
      case 'exchange':
        await exchange(call, generation)
        break
      case 'preview':
        await buildPreview(call)
        break
      case 'resolve': {
        const conflict = preview?.plan.conflicts.find(
          (entry) => entry.id === action.id && !entry.supersededBy,
        )
        if (!conflict || !preview) throw new Error('sync-preview-stale')
        if (!conflict.resolvable) throw new Error('sync-structure-conflict')
        choices[action.id] = action.choice
        const result = planWithChoices({
          snapshot: preview.source,
          events: preview.events,
          appliedClock: preview.clock,
          groupId: data.value.groupId ?? undefined,
        })
        preview.plan = result.plan
        showPlan(preview.plan, result.changedChoices)
        break
      }
      case 'resetChoices': {
        choices = Object.create(null)
        if (!preview) {
          clearPreview()
          return
        }
        const result = planWithChoices({
          snapshot: preview.source,
          events: preview.events,
          appliedClock: preview.clock,
          groupId: data.value.groupId ?? undefined,
        })
        preview.plan = result.plan
        showPlan(preview.plan, false)
        break
      }
      case 'apply':
        await apply(call, generation)
        break
      case 'diagnostics': {
        const report = z
          .object({
            protocol: count,
            mode: z.literal('public-relay'),
            enabled: z.boolean(),
            paused: z.boolean(),
            relayConfigured: z.boolean(),
            hasAccessToken: z.boolean(),
            errors: z.array(z.string()).max(100),
          })
          .parse(await call('diagnostics'))
        const issues = report.errors.map(syncErrorMessage)
        const payload = {
          protocol: report.protocol,
          mode: report.mode,
          enabled: report.enabled,
          paused: report.paused,
          relayConfigured: report.relayConfigured,
          hasAccessToken: report.hasAccessToken,
          issues,
        }
        update({
          diagnostics: {
            ...payload,
            rawJson: JSON.stringify(payload, null, 2),
          },
          message: issues.length
            ? t('同步诊断完成：协议 v{protocol}，记录了 {count} 项近期问题。', {
                protocol: report.protocol,
                count: issues.length,
              })
            : t('同步诊断完成：协议 v{protocol}，当前未发现错误。', {
                protocol: report.protocol,
              }),
        })
        break
      }
      case 'cancel':
        return
    }
    await status(call)
  }
  function setAutoApply(enabled: boolean) {
    if (!alive || !options.current()) return
    const next = Boolean(enabled)
    safeWriteSetting(autoApplyKey(options.scope), next ? 'true' : 'false')
    update({
      autoApply: next,
      ...(!next ? { autoApplyPending: false } : {}),
    })
  }
  async function flushAutoApplyIfReady(): Promise<boolean> {
    if (!alive || !options.current()) return false
    if (!data.value.autoApply || !data.value.autoApplyPending) return false
    if (options.blockedReason()) return false
    if (active) return false
    active = true
    const generation = ++epoch
    const previousActive = activeTask
    const previousRefresh = refreshTask
    let applied = false
    update({ phase: 'busy', stage: 'planning', progress: null, error: null })
    let task!: Promise<void>
    task = (async () => {
      try {
        if (previousActive) await previousActive.catch(() => {})
        if (previousRefresh) await previousRefresh.catch(() => {})
        if (!alive || generation !== epoch || !options.current()) return
        if (!data.value.autoApply || !data.value.autoApplyPending) return
        if (options.blockedReason()) return
        const call = request(generation)
        const currentStatus = await status(call)
        if (
          !currentStatus.journal.groupId ||
          !currentStatus.transport.enabled ||
          currentStatus.transport.paused
        ) {
          update({ autoApplyPending: false })
          return
        }
        if (currentStatus.journal.pending === 0) {
          clearPreview()
          update({ autoApplyPending: false })
          return
        }
        await buildPreview(call)
        const built = preview
        if (!built || built.plan.appliedIds.length === 0) {
          update({ autoApplyPending: false })
          return
        }
        const unresolved = built.plan.conflicts.filter(
          (entry) => !entry.supersededBy && (!entry.resolvable || !entry.choice),
        ).length
        if (unresolved > 0 || built.plan.blocked) {
          update({ autoApplyPending: false })
          return
        }
        if (options.blockedReason()) return
        applied = await apply(call, generation, { auto: true })
        await status(call)
      } catch (issue) {
        if (alive && generation === epoch && options.current()) {
          update({
            phase: 'error',
            stage: 'idle',
            progress: null,
            autoApplyPending: false,
            error: syncErrorMessage(issue),
          })
        }
      } finally {
        if (activeTask === task) activeTask = undefined
        if (alive && generation === epoch) {
          active = false
          if (data.value.phase === 'busy') update({ phase: 'idle', stage: 'idle', progress: null })
          else if (data.value.stage !== 'idle' || data.value.progress !== null)
            update({ stage: 'idle', progress: null })
        }
      }
    })()
    activeTask = task
    await task
    return applied
  }
  async function run(action: SyncAction) {
    if (!alive || !options.current()) return
    if (action.type === 'clearInvite') {
      if (data.value.invite !== null) update({ invite: null })
      return
    }
    if (action.type === 'setAutoApply') {
      setAutoApply(action.enabled)
      return
    }
    if (action.type === 'flushAutoApply') {
      await flushAutoApplyIfReady()
      return
    }
    if (action.type === 'cancel') {
      if (committing) {
        update({ message: '正在提交合入，已提交的学习内容会保留。' })
        return
      }
      const generation = ++epoch
      active = true
      clearPreview()
      update({
        phase: 'busy',
        stage: 'idle',
        progress: null,
        error: null,
        message: syncErrorMessage('sync-cancelled'),
      })
      await options.request('cancel', {}).catch(() => {})
      if (alive && generation === epoch && options.current()) {
        active = false
        update({ phase: 'idle', stage: 'idle', progress: null })
      }
      return
    }
    if (active) return
    active = true
    const generation = ++epoch
    const previousActive = activeTask
    const previousRefresh = refreshTask
    update({
      phase: 'busy',
      stage: 'idle',
      progress: null,
      error: null,
      ...(action.type === 'refresh' ? {} : { message: null }),
    })
    let task!: Promise<void>
    task = (async () => {
      try {
        if (previousActive) await previousActive.catch(() => {})
        if (previousRefresh) await previousRefresh.catch(() => {})
        if (!alive || generation !== epoch || !options.current()) return
        await execute(action, request(generation), generation)
      } catch (issue) {
        if (alive && generation === epoch && options.current())
          update({ phase: 'error', stage: 'idle', progress: null, error: syncErrorMessage(issue) })
      } finally {
        if (activeTask === task) activeTask = undefined
        if (alive && generation === epoch) {
          active = false
          if (data.value.phase === 'busy') update({ phase: 'idle', stage: 'idle', progress: null })
          else if (data.value.stage !== 'idle' || data.value.progress !== null)
            update({ stage: 'idle', progress: null })
        }
      }
    })()
    activeTask = task
    return task
  }
  return {
    state,
    run,
    setAutoApply,
    flushAutoApplyIfReady,
    async refresh() {
      if (!alive || active || activeTask || refreshing || !options.current()) return
      const generation = epoch
      refreshing = true
      let task!: Promise<void>
      task = (async () => {
        try {
          await status(request(generation))
        } catch (issue) {
          if (alive && generation === epoch && options.current())
            update({ error: syncErrorMessage(issue) })
        } finally {
          refreshing = false
          if (refreshTask === task) refreshTask = undefined
        }
      })()
      refreshTask = task
      return task
    },
    dispose() {
      if (closing) return closing
      alive = false
      epoch++
      active = false
      stagedToken = ''
      lastRelayClock = null
      loadedGroupId = null
      preview = undefined
      choices = Object.create(null)
      data.value = emptySyncUiState()
      const inflight = [activeTask, refreshTask].filter(Boolean) as Promise<void>[]
      closing = options
        .request('cancel', {})
        .catch(() => {})
        .then(() => Promise.allSettled(inflight))
        .then(() => options.request('deactivate', {}).catch(() => {}))
        .then(() => {})
      return closing
    },
  }
}
