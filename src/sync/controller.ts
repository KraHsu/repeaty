import { computed, shallowRef } from 'vue'
import { z } from 'zod'
import { t } from '../i18n'
import type { Library } from '../core/model'
import type { RetiredNote } from '../desktop/retirement'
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
import { isValidRelayUrl, type SyncAction, type SyncUiController, type SyncUiState } from './ui'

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
}
export interface DeviceSyncController extends SyncUiController {
  refresh(): Promise<void>
  dispose(): Promise<void>
}
export const emptySyncUiState = (): SyncUiState => ({
  available: false,
  phase: 'idle',
  enabled: false,
  paused: false,
  deviceId: '',
  groupId: null,
  relayUrl: '',
  hasAccessToken: false,
  invite: null,
  pending: 0,
  conflicts: [],
  preview: null,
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
): DeviceSyncController {
  const data = shallowRef<SyncUiState>({ ...emptySyncUiState(), available: true })
  let alive = true,
    epoch = 0,
    active = false,
    refreshing = false
  let committing = false
  let closing: Promise<void> | undefined
  let activeTask: Promise<void> | undefined
  let refreshTask: Promise<void> | undefined
  let stagedToken = ''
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
    update({ preview: null, conflicts: [] })
  }
  async function status(call: SyncRequest) {
    const result = statusSchema.parse(await call('status'))
    const { transport, journal } = result
    parseSyncClock(journal.clock)
    if (data.value.groupId && data.value.groupId !== journal.groupId) {
      clearPreview()
      stagedToken = ''
      update({ invite: null })
    }
    const hasGroup = Boolean(journal.groupId)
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
  function showPlan(plan: SyncPlan, changedChoices = false) {
    const conflicts = plan.conflicts.filter((entry) => !entry.choice && !entry.supersededBy)
    const applied = new Set(plan.appliedIds)
    const value = (entry: unknown) => {
      const envelope = entry as { present: boolean; value?: unknown }
      return envelope.present ? envelope.value : undefined
    }
    update({
      conflicts: conflicts.map((entry) => ({
        id: entry.id,
        store: entry.store,
        recordId: entry.recordId,
        label: conflictLabel(entry, plan.proposedSnapshot),
        fields: entry.path ? [entry.path] : [],
        kind: entry.kind,
        resolvable: entry.resolvable,
        local: value(entry.local),
        remote: value(entry.remote),
      })),
      preview:
        plan.blocked || !plan.appliedIds.length
          ? null
          : {
              changes:
                preview?.events.reduce(
                  (total, event) => total + (applied.has(event.id) ? event.changes.length : 0),
                  0,
                ) ?? 0,
              events: plan.appliedIds.length,
            },
      message:
        [
          changedChoices ? '关联冲突已变化，请重新检查剩余的版本选择。' : null,
          plan.pending.length ? syncErrorMessage('sync-dependency-missing') : null,
        ]
          .filter(Boolean)
          .join('\n') || null,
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
  async function buildPreview(call: SyncRequest) {
    preview = undefined
    update({ preview: null, conflicts: [] })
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
  async function pushEventsToRelay(call: SyncRequest, groupId: string) {
    const relay = relayStatusSchema.parse(await call('relay/status'))
    if (relay.groupId !== groupId) throw new Error('sync-wrong-group')
    const cursor = parseSyncClock(relay.receivedClock)
    let limit = 128
    while (true) {
      const batch = parseSyncEvents(await call('journal/list', { clock: cursor, limit }), groupId)
      if (!batch.length) return
      try {
        const response = z
          .object({ receivedClock: z.unknown() })
          .parse(await call('relay/events/push', { events: batch }))
        parseSyncClock(response.receivedClock)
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
    }
  }
  async function pushObjectsToRelay(call: SyncRequest) {
    const { objects } = inventorySchema.parse(await call('objects/info'))
    if (!objects.length) return
    const relayInventory = relayInventorySchema.parse(await call('relay/objects/list'))
    const completeOnRelay = new Set(
      relayInventory.objects
        .filter((entry) => entry.complete)
        .map((entry) => `${entry.kind}\0${entry.id}\0${entry.mime}\0${entry.hash}\0${entry.size}`),
    )
    for (const object of objects) {
      const key = `${object.kind}\0${object.id}\0${object.mime}\0${object.hash}\0${object.size}`
      if (completeOnRelay.has(key)) continue
      const progress = progressSchema.parse(await call('relay/objects/init', { object }))
      if (!progress.complete) {
        const received = new Set(progress.received)
        for (let index = 0; index * CHUNK_BYTES < object.size; index++) {
          if (received.has(index)) continue
          const offset = index * CHUNK_BYTES
          const chunk = chunkSchema.parse(await call('objects/read', { object, offset }))
          if (chunk.offset !== offset) throw invalid()
          progressSchema.parse(await call('relay/objects/write', { object, ...chunk }))
        }
        const finished = z
          .object({ complete: z.literal(true) })
          .parse(await call('relay/objects/finish', { object }))
        if (!finished.complete) throw invalid()
      }
    }
  }
  async function pullEventsFromRelay(call: SyncRequest, groupId: string) {
    const local = journalSchema.parse(await call('journal/status'))
    if (local.groupId !== groupId) throw new Error('sync-workspace-changed')
    // This traversal cursor never becomes the applied frontier. The receiver acknowledges only contiguous receipt.
    const cursor = parseSyncClock(local.receivedClock ?? {})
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
    }
  }
  async function pullObjectsFromRelay(call: SyncRequest) {
    const { objects } = relayInventorySchema.parse(await call('relay/objects/list'))
    for (const entry of objects) {
      if (!entry.complete) continue
      const object = {
        kind: entry.kind,
        id: entry.id,
        mime: entry.mime,
        hash: entry.hash,
        size: entry.size,
      }
      const progress = progressSchema.parse(await call('objects/info', { object }))
      if (progress.complete) continue
      const received = new Set(progress.received)
      for (let index = 0; index * CHUNK_BYTES < object.size; index++) {
        if (received.has(index)) continue
        const offset = index * CHUNK_BYTES
        const chunk = chunkSchema.parse(await call('relay/objects/read', { object, offset }))
        if (chunk.offset !== offset) throw invalid()
        progressSchema.parse(await call('objects/write', { object, ...chunk }))
      }
      const finished = z
        .object({ complete: z.literal(true) })
        .parse(await call('objects/finish', { object }))
      if (!finished.complete) throw invalid()
    }
  }
  async function exchange(call: SyncRequest) {
    clearPreview()
    const currentStatus = await status(call)
    const groupId = currentStatus.journal.groupId
    if (!groupId || !currentStatus.transport.enabled) throw new Error('sync-not-enabled')
    if (currentStatus.transport.paused) throw new Error('sync-paused')
    if (!currentStatus.transport.relayUrl) throw new Error('sync-relay-required')
    await pushEventsToRelay(call, groupId)
    await pushObjectsToRelay(call)
    await pullEventsFromRelay(call, groupId)
    await pullObjectsFromRelay(call)
    update({ message: '同步交换完成。请预览收到的更新，再确认合入。' })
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
  async function apply(call: SyncRequest, generation: number) {
    if (options.blockedReason()) throw new Error('sync-study-active')
    const pending = preview
    if (!pending || pending.plan.blocked || !pending.plan.appliedIds.length)
      throw new Error('sync-conflict-blocked')
    const latest = await snapshot(call)
    if (
      latest.groupId !== pending.groupId ||
      latest.revision !== pending.revision ||
      !sameSyncValue(latest.clock, pending.clock)
    ) {
      clearPreview()
      throw new Error('sync-preview-stale')
    }
    const bodies = await documentBodies(call, pending.plan.snapshot)
    const retired = snapshotToRetired(pending.plan.snapshot, bodies)
    current(generation)
    if (options.blockedReason()) throw new Error('sync-study-active')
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
    update({ message: '同步更新已合入学习库。' })
    try {
      await options.afterApply?.()
    } catch {
      if (alive && generation === epoch && options.current())
        update({ error: '同步已合入，但插件设置暂未刷新，请重新打开学习库。' })
    }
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
        await call('join', { invitation })
        stagedToken = ''
        update({ message: '已加入同步组。现在可以立即同步。' })
        break
      }
      case 'invite':
        update({ invite: JSON.stringify(inviteSchema.parse(await call('invite'))) })
        break
      case 'leave':
        await call('leave')
        clearPreview()
        stagedToken = ''
        update({
          invite: null,
          groupId: null,
          relayUrl: '',
          hasAccessToken: false,
          pending: 0,
          message: '已退出同步组，学习内容和插件数据保留。',
        })
        break
      case 'pause':
        await call('pause')
        update({ invite: null })
        break
      case 'resume':
        await call('resume')
        break
      case 'clearInvite':
        update({ invite: null })
        return
      case 'exchange':
        await exchange(call)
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
  async function run(action: SyncAction) {
    if (!alive || !options.current()) return
    if (action.type === 'clearInvite') {
      if (data.value.invite !== null) update({ invite: null })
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
      update({ phase: 'busy', error: null, message: syncErrorMessage('sync-cancelled') })
      await options.request('cancel', {}).catch(() => {})
      if (alive && generation === epoch && options.current()) {
        active = false
        update({ phase: 'idle' })
      }
      return
    }
    if (active) return
    active = true
    const generation = ++epoch
    const previousActive = activeTask
    const previousRefresh = refreshTask
    update({ phase: 'busy', error: null, ...(action.type === 'refresh' ? {} : { message: null }) })
    let task!: Promise<void>
    task = (async () => {
      try {
        if (previousActive) await previousActive.catch(() => {})
        if (previousRefresh) await previousRefresh.catch(() => {})
        if (!alive || generation !== epoch || !options.current()) return
        await execute(action, request(generation), generation)
      } catch (issue) {
        if (alive && generation === epoch && options.current())
          update({ phase: 'error', error: syncErrorMessage(issue) })
      } finally {
        if (activeTask === task) activeTask = undefined
        if (alive && generation === epoch) {
          active = false
          if (data.value.phase === 'busy') update({ phase: 'idle' })
        }
      }
    })()
    activeTask = task
    return task
  }
  return {
    state,
    run,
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
