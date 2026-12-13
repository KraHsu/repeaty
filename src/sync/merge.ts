import {
  canonicalSyncValue,
  parseSyncClock,
  parseSyncEvents,
  retiredStores,
  sameSyncValue,
  syncFailure,
  syncFingerprint,
  syncStore,
  type SyncClock,
  type SyncChange,
  type SyncEvent,
  type SyncSnapshot,
} from './protocol'
import {
  cloneSyncSnapshot,
  normalizeSyncPositions,
  syncRow,
  validateSyncSnapshot,
  libraryFromSnapshot,
} from './projection'
import {
  mediaTypes,
  recordSchemas,
  variants,
  type Card,
  type Deck,
  type Library,
  type Media,
  type Note,
} from '../core/model'
import { referencedSource } from '../core/source-data'
import { materialLocatorMatches, validateMaterialChanges } from '../core/material-data'
import { validateAutomationReceipts } from '../core/automation-data'
import type { SyncAffectedRecord } from './ui'

export type { SyncAffectedRecord }
export type SyncChoice = 'local' | 'remote'
export interface SyncConflict {
  id: string
  eventId: string
  store: string
  recordId: string
  path: string
  kind: 'content' | 'schedule' | 'delete-edit' | 'history' | 'structure'
  base: unknown
  local: unknown
  remote: unknown
  resolvable: boolean
  choice?: SyncChoice
  supersededBy?: string
  /** Local-only diagnostic details for structural conflicts; never enters wire protocol or conflict identity. */
  affectedRecords?: SyncAffectedRecord[]
}
export interface SyncPending {
  eventId: string
  missing: SyncClock
}
export interface SyncPlan {
  snapshot: SyncSnapshot
  /** Preview only. Never persist this while blocked is true. */
  proposedSnapshot: SyncSnapshot
  conflicts: SyncConflict[]
  clock: SyncClock
  appliedIds: string[]
  pending: SyncPending[]
  blocked: boolean
  /** Local causal resolution transaction; broadcast only after a successful apply. */
  resolutionChanges: SyncChange[]
}
export interface SyncPlanInput {
  snapshot: SyncSnapshot
  events: unknown
  appliedClock: SyncClock
  groupId?: string
}

const absent = Symbol('absent')
type Field = unknown | typeof absent
const equal = (a: Field, b: Field) => (a === absent || b === absent ? a === b : sameSyncValue(a, b))
const exposed = (value: Field) => (value === absent ? { present: false } : { present: true, value })
const plain = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const historyStores = new Set(['reviews', 'practices', 'attempts', 'studyEvents', 'studyActivity'])
const field = (record: Record<string, unknown>, key: string): Field =>
  Object.hasOwn(record, key) ? record[key] : absent
const sequenceAt = (clock: SyncClock, device: string) =>
  Object.hasOwn(clock, device) ? clock[device]! : 0

const MAX_AFFECTED_RECORDS = 50

/** Local-only inspection of why a proposed snapshot failed structural validation. */
function collectStructuralAffectedRecords(
  beforeSnapshot: SyncSnapshot,
  nextSnapshot: SyncSnapshot,
  appliedEvents: SyncEvent[],
  issue: unknown,
): SyncAffectedRecord[] {
  const results: SyncAffectedRecord[] = []
  const seen = new Set<string>()
  const add = (store: string, recordId: string, reason: string) => {
    if (results.length >= MAX_AFFECTED_RECORDS || !recordId) return
    const key = JSON.stringify([store, recordId, reason])
    if (seen.has(key)) return
    seen.add(key)
    results.push({ store, recordId, reason })
  }

  try {
    // 1. Check per-record schema validity on active records
    for (const [store, rows] of Object.entries(nextSnapshot.records ?? {})) {
      const schema = recordSchemas[store as keyof typeof recordSchemas]
      if (!schema || !rows || typeof rows !== 'object') continue
      for (const [id, row] of Object.entries(rows)) {
        const parsed = schema.safeParse(row?.value)
        if (!parsed.success || (parsed.data as { id?: unknown }).id !== id) {
          add(store, id, '记录格式无效')
        }
      }
    }

    // 2. Active referential & domain invariant checks
    const records = nextSnapshot.records ?? {}
    const decks = new Map(
      Object.entries(records.decks ?? {}).map(([id, row]) => [id, row.value as Deck]),
    )
    const notes = new Map(
      Object.entries(records.notes ?? {}).map(([id, row]) => [id, row.value as Note]),
    )
    const cards = new Map(
      Object.entries(records.cards ?? {}).map(([id, row]) => [id, row.value as Card]),
    )
    const media = new Map(
      Object.entries(records.media ?? {}).map(([id, row]) => [id, row.value as Media]),
    )
    const sources = new Map(
      Object.entries(records.sources ?? {}).map(([id, row]) => [
        id,
        row.value as Library['sources'][number],
      ]),
    )
    const practices = new Map(
      Object.entries(records.practices ?? {}).map(([id, row]) => [
        id,
        row.value as Library['practices'][number],
      ]),
    )
    const reviews = new Map(
      Object.entries(records.reviews ?? {}).map(([id, row]) => [
        id,
        row.value as Library['reviews'][number],
      ]),
    )
    const fsrsModels = new Map(
      Object.entries(records.fsrsModels ?? {}).map(([id, row]) => [
        id,
        row.value as Library['fsrsModels'][number],
      ]),
    )
    const connections = new Set(Object.keys(records.sourceConnections ?? {}))
    const folders = new Set(Object.keys(records.materialFolders ?? {}))

    for (const [id, row] of Object.entries(records.studySettings ?? {})) {
      const settings = row.value as Library['studySettings'][number]
      const modelId = settings?.activeFsrsModelId
      if (modelId && (!fsrsModels.has(modelId) || fsrsModels.get(modelId)?.deckId))
        add('studySettings', id, '默认记忆参数不存在或不适用')
    }

    for (const [id, deck] of decks) {
      const modelId = deck?.activeFsrsModelId
      if (modelId) {
        const model = fsrsModels.get(modelId)
        if (!model || model.deckId !== id) add('decks', id, '卡组记忆参数不存在或不适用')
      }
    }

    const cardsByNote = new Map<string, Card[]>()
    for (const [id, card] of cards) {
      if (!card || typeof card.noteId !== 'string' || !notes.has(card.noteId)) {
        add('cards', id, '卡片所属笔记不存在')
      } else {
        const list = cardsByNote.get(card.noteId) ?? []
        list.push(card)
        cardsByNote.set(card.noteId, list)
      }
    }

    for (const [id, note] of notes) {
      if (!note) continue
      if (typeof note.deckId !== 'string' || !decks.has(note.deckId)) {
        add('notes', id, '笔记所属卡组不存在')
      }
      const frontBackMedia = [...(note.frontMedia ?? []), ...(note.backMedia ?? [])]
      const inlineMedia = (note.inlineMedia ?? []).map((ref) => ref.mediaId)
      if (
        frontBackMedia.some(
          (mediaId) =>
            !media.has(mediaId) ||
            !mediaTypes.includes(media.get(mediaId)?.type as (typeof mediaTypes)[number]),
        ) ||
        inlineMedia.some(
          (mediaId) =>
            !mediaTypes.includes(media.get(mediaId)?.type as (typeof mediaTypes)[number]),
        )
      ) {
        add('notes', id, '笔记引用的媒体不存在')
      }
      if (note.excerpt) {
        const parent = sources.get(note.excerpt.sourceId)
        const version = parent && referencedSource(parent, note.excerpt)
        if (
          !version ||
          note.excerpt.end > version.characters ||
          note.excerpt.end - note.excerpt.start !== note.excerpt.quote.length ||
          (note.excerpt.locator && !materialLocatorMatches(version, note.excerpt.locator)) ||
          Object.values(note.plugin?.variantLocators ?? {}).some(
            (locator) => !version || !materialLocatorMatches(version, locator),
          )
        ) {
          add('notes', id, '摘录与来源不匹配')
        }
      }
      try {
        const expected = variants(note).sort()
        const actualCards = cardsByNote.get(id) ?? []
        const actual = actualCards.map((card) => card.variant).sort()
        if (expected.join(',') !== actual.join(',')) {
          add('notes', id, '卡片与笔记生成规则不匹配')
          const expectedSet = new Set(expected)
          const counts = new Map<string, number>()
          for (const card of actualCards) {
            const seenCount = (counts.get(card.variant) ?? 0) + 1
            counts.set(card.variant, seenCount)
            if (!expectedSet.has(card.variant) || seenCount > 1) {
              add('cards', card.id, '卡片与笔记生成规则不匹配')
            }
          }
        }
      } catch {
        add('notes', id, '挖空格式不正确')
      }
    }

    for (const [id, review] of reviews) {
      if (!review || !cards.has(review.cardId)) {
        add('reviews', id, '复习记录对应的卡片不存在')
      } else if (review.practiceId && practices.get(review.practiceId)?.cardId !== review.cardId) {
        add('reviews', id, '评分与练习不匹配')
      }
    }

    for (const [id, practice] of practices) {
      if (!practice || !cards.has(practice.cardId)) {
        add('practices', id, '练习对应的卡片不存在')
      } else if (practice.reviewId) {
        const review = reviews.get(practice.reviewId)
        if (
          !review ||
          review.practiceId !== practice.id ||
          review.cardId !== practice.cardId ||
          review.rating !== practice.rating
        ) {
          add('practices', id, '评分与练习不匹配')
        }
      }
    }

    for (const [id, row] of Object.entries(records.attempts ?? {})) {
      const attempt = row.value as { practiceId?: unknown }
      if (typeof attempt?.practiceId !== 'string' || !practices.has(attempt.practiceId)) {
        add('attempts', id, '提交对应的练习不存在')
      }
    }

    for (const [id, source] of sources) {
      if (!source) continue
      const snapshots = [source, ...(source.versions ?? [])]
      for (const snap of snapshots) {
        const asset = media.get(snap.mediaId)
        if (
          !asset ||
          asset.type !== (snap.format === 'markdown' ? 'text/markdown' : 'text/plain')
        ) {
          add('sources', id, '来源正文缺失或格式不正确')
        }
        if (snap.document) {
          if (!media.has(snap.document.originalMediaId))
            add('sources', id, '来源正文缺失或格式不正确')
          for (const res of snap.document.resources ?? []) {
            if (!media.has(res.mediaId)) add('sources', id, '来源关联对象不存在或无效')
          }
        }
      }
      if (source.origin) {
        const parent = sources.get(source.origin.sourceId)
        const version = parent && referencedSource(parent, source.origin)
        if (!version || source.origin.end > version.characters) {
          add('sources', id, '摘录与来源不匹配')
        }
      }
      if (source.folderId && !folders.has(source.folderId)) {
        add('sources', id, '来源关联对象不存在或无效')
      }
      if (source.binding && !connections.has(source.binding.connectionId)) {
        add('sources', id, '来源关联对象不存在或无效')
      }
    }

    for (const [id, row] of Object.entries(records.sourceCandidates ?? {})) {
      const candidate = row.value as Library['sourceCandidates'][number]
      if (!candidate) continue
      if (
        !connections.has(candidate.connectionId) ||
        (candidate.mediaId && !media.has(candidate.mediaId))
      ) {
        add('sourceCandidates', id, '来源关联对象不存在或无效')
      }
    }

    // 3. Retired record reference & duplicate checks
    const exists = (store: string, targetId: unknown) =>
      typeof targetId === 'string' &&
      Boolean(
        syncRow(nextSnapshot, store, targetId) ||
        syncRow(nextSnapshot, `retired:${store}`, targetId),
      )
    const retiredExists = (store: string, targetId: unknown) =>
      typeof targetId === 'string' && Boolean(syncRow(nextSnapshot, `retired:${store}`, targetId))
    const activeVariants = new Set(
      [...cards.values()].map((card) => JSON.stringify([card.noteId, card.variant])),
    )
    for (const store of retiredStores) {
      for (const [id, row] of Object.entries(nextSnapshot.retired?.[store] ?? {})) {
        const val = row.value as Record<string, unknown>
        if (
          (store === 'cards' && !exists('notes', val.noteId)) ||
          (['reviews', 'practices'].includes(store) && !retiredExists('cards', val.cardId)) ||
          (store === 'attempts' && !retiredExists('practices', val.practiceId)) ||
          (store === 'documents' && !exists('notes', val.id))
        ) {
          add(`retired:${store}`, id, '已停用记录的关联对象不存在')
        }
        if (
          ['cards', 'reviews', 'practices', 'attempts'].includes(store) &&
          syncRow(nextSnapshot, store, id)
        ) {
          add(`retired:${store}`, id, '已停用记录与现有记录冲突')
        }
        if (store === 'cards') {
          const variant = JSON.stringify([val.noteId, val.variant])
          if (activeVariants.has(variant)) add('retired:cards', id, '已停用记录与现有记录冲突')
          activeVariants.add(variant)
        }
      }
    }

    // 4. Immutability checks (material versions, material receipts, automation receipts)
    const code = issue instanceof Error ? issue.message : ''
    if (code === 'material-version-immutable') {
      for (const [id, row] of Object.entries(records.sources ?? {})) {
        const prior = beforeSnapshot.records.sources?.[id]
        if (prior && !sameSyncValue(prior.value, row.value)) {
          add('sources', id, '材料历史版本不可修改')
        }
      }
    } else if (code === 'material-receipt-immutable') {
      for (const [id, row] of Object.entries(records.materialReceipts ?? {})) {
        const prior = beforeSnapshot.records.materialReceipts?.[id]
        if (prior && !sameSyncValue(prior.value, row.value)) {
          add('materialReceipts', id, '材料记录不可修改')
        }
      }
    } else if (code === 'sync-immutable-receipt') {
      for (const [id, row] of Object.entries(records.automationReceipts ?? {})) {
        const prior = beforeSnapshot.records.automationReceipts?.[id]
        if (prior && !sameSyncValue(prior.value, row.value)) {
          add('automationReceipts', id, '自动化记录不可修改')
        }
      }
    }
  } catch {
    // Diagnostic collection must never mask or alter the structural conflict itself.
  }

  // 5. Fallback: attribute to records touched by the applied events if no specific mismatch was isolated
  if (!results.length) {
    for (const event of appliedEvents) {
      for (const change of event.changes) {
        add(change.store, change.id, '关联记录存在冲突')
        if (results.length >= MAX_AFFECTED_RECORDS) break
      }
      if (results.length >= MAX_AFFECTED_RECORDS) break
    }
  }
  return results
}

/**
 * Plans an atomic application of complete causal transactions. Receiving an event is
 * not applying it: unresolved conflicts and invalid structure leave both clock and
 * snapshot unchanged. The caller retains every envelope, including undo tombstones.
 */
export function planSync(input: SyncPlanInput, choices: Record<string, SyncChoice> = {}): SyncPlan {
  validateSyncSnapshot(input.snapshot)
  const originalClock = parseSyncClock(input.appliedClock)
  const events = parseSyncEvents(input.events, input.groupId)
  const eventById = new Map(events.map((event) => [event.id, event]))
  const clock = { ...originalClock }
  const snapshot = cloneSyncSnapshot(input.snapshot)
  const remoteProjection = cloneSyncSnapshot(input.snapshot)
  const conflicts: SyncConflict[] = [],
    appliedIds: string[] = []
  const conflictsByRecord = new Map<string, SyncConflict[]>()
  const appliedClockByRecord = new Map<string, SyncClock>()
  const conflictContents = new Map<string, string>()
  const waiting = new Map(
    events
      .filter((event) => event.sequence > sequenceAt(originalClock, event.deviceId))
      .map((event) => [event.id, event]),
  )
  const missing = (event: SyncEvent): SyncClock =>
    Object.fromEntries(
      Object.entries(event.clock).filter(
        ([device, sequence]) => sequenceAt(clock, device) < sequence,
      ),
    )
  const dominates = (left: SyncClock, right: SyncClock) =>
    Object.entries(right).every(([device, sequence]) => sequenceAt(left, device) >= sequence)
  const dependents = new Map<string, string[]>()
  const needed = new Map<string, number>()
  const ready: string[] = []
  const dependencyKey = (device: string, sequence: number) => JSON.stringify([device, sequence])
  function readyPush(id: string) {
    ready.push(id)
    let at = ready.length - 1
    while (at > 0) {
      const parent = (at - 1) >>> 1
      if (ready[parent]! <= ready[at]!) break
      ;[ready[parent], ready[at]] = [ready[at]!, ready[parent]!]
      at = parent
    }
  }
  function readyPop(): string {
    const first = ready[0]!,
      last = ready.pop()!
    if (ready.length) {
      ready[0] = last
      let at = 0
      while (true) {
        let child = at * 2 + 1
        if (child >= ready.length) break
        if (child + 1 < ready.length && ready[child + 1]! < ready[child]!) child++
        if (ready[at]! <= ready[child]!) break
        ;[ready[at], ready[child]] = [ready[child]!, ready[at]!]
        at = child
      }
    }
    return first
  }
  for (const event of waiting.values()) {
    const dependencies = Object.entries(missing(event))
    needed.set(event.id, dependencies.length)
    if (!dependencies.length) readyPush(event.id)
    for (const [device, sequence] of dependencies) {
      const key = dependencyKey(device, sequence)
      const ids = dependents.get(key) ?? []
      ids.push(event.id)
      dependents.set(key, ids)
    }
  }

  function conflict(
    event: SyncEvent,
    store: string,
    recordId: string,
    path: string,
    kind: SyncConflict['kind'],
    base: Field,
    local: Field,
    remote: Field,
    resolvable = true,
    affectedRecords?: SyncAffectedRecord[],
  ): Field {
    // Choices are directional. Reversing the same two versions must require a
    // fresh choice instead of silently selecting the opposite content.
    const identity = {
      store,
      recordId,
      path,
      kind,
      base: exposed(base),
      local: exposed(local),
      remote: exposed(remote),
    }
    const content = canonicalSyncValue(identity)
    const id = `sync-conflict:${syncFingerprint(identity)}`
    if (conflictContents.has(id) && conflictContents.get(id) !== content)
      return syncFailure('sync-conflict-identity-collision')
    conflictContents.set(id, content)
    const choice = Object.hasOwn(choices, id) ? choices[id] : undefined
    if (choice !== undefined && choice !== 'local' && choice !== 'remote')
      return syncFailure('sync-invalid-choice')
    const entry: SyncConflict = {
      id,
      eventId: event.id,
      store,
      recordId,
      path,
      kind,
      base: exposed(base),
      local: exposed(local),
      remote: exposed(remote),
      resolvable,
      ...(choice && resolvable ? { choice } : {}),
      ...(affectedRecords?.length ? { affectedRecords } : {}),
    }
    conflicts.push(entry)
    const key = JSON.stringify([store, recordId])
    const entries = conflictsByRecord.get(key) ?? []
    entries.push(entry)
    conflictsByRecord.set(key, entries)
    return choice === 'remote' && resolvable ? remote : local
  }

  function merge(
    event: SyncEvent,
    store: string,
    id: string,
    before: unknown,
    current: unknown,
    after: unknown,
  ): unknown {
    if (sameSyncValue(current, before)) return after
    if (sameSyncValue(current, after) || sameSyncValue(before, after)) return current
    if (current === null || after === null || before === null)
      return conflict(
        event,
        store,
        id,
        '',
        current === null || after === null ? 'delete-edit' : 'content',
        before,
        current,
        after,
      )
    const { section, store: actualStore } = syncStore(store)
    if (section === 'values' || !plain(before) || !plain(current) || !plain(after))
      return conflict(event, store, id, '', 'content', before, current, after)
    const result: Record<string, unknown> = Object.create(null)
    const keys = [
      ...new Set([...Object.keys(before), ...Object.keys(current), ...Object.keys(after)]),
    ].sort()
    for (const key of keys) {
      const base = field(before, key),
        local = field(current, key),
        remote = field(after, key)
      let value: Field
      if (equal(local, base)) value = remote
      else if (equal(local, remote) || equal(remote, base)) value = local
      else if (
        key === 'updatedAt' &&
        actualStore === 'cards' &&
        !sameSyncValue(current.schedule, after.schedule) &&
        !sameSyncValue(before.schedule, current.schedule) &&
        !sameSyncValue(before.schedule, after.schedule)
      ) {
        // A selected real schedule keeps its original timestamp as one unit.
        value = equal(result.schedule, after.schedule) ? remote : local
      } else if (key === 'updatedAt' && typeof local === 'string' && typeof remote === 'string') {
        // This is bookkeeping only: preserve a deterministic observed timestamp,
        // never use it to select content, a schedule, or another user's changes.
        value = syncFingerprint(local) < syncFingerprint(remote) ? local : remote
      } else
        value = conflict(
          event,
          store,
          id,
          key,
          key === 'schedule' ? 'schedule' : historyStores.has(actualStore) ? 'history' : 'content',
          base,
          local,
          remote,
        )
      if (value !== absent) result[key] = value
    }
    return result
  }

  while (ready.length) {
    const event = waiting.get(readyPop())!
    for (const change of event.changes) {
      const rawTarget = syncStore(change.store)
      const rawRows = { ...(remoteProjection[rawTarget.section][rawTarget.store] ?? {}) }
      if (change.after === null) delete rawRows[change.id]
      else
        Object.defineProperty(rawRows, change.id, {
          value: {
            value: change.after,
            position:
              change.position ?? rawRows[change.id]?.position ?? Object.keys(rawRows).length,
          },
          enumerable: true,
          writable: true,
          configurable: true,
        })
      Object.defineProperty(remoteProjection[rawTarget.section], rawTarget.store, {
        value: rawRows,
        enumerable: true,
        writable: true,
        configurable: true,
      })
      let target = change.store
      // A rating on another device does not resurrect a retired card. Its exact
      // generated schedule can still be reconciled inside the retained record.
      if (
        target === 'cards' &&
        !syncRow(snapshot, target, change.id) &&
        syncRow(snapshot, 'retired:cards', change.id) &&
        plain(change.before) &&
        plain(change.after)
      ) {
        const scheduling = new Set(['schedule', 'updatedAt', 'leech', 'autoBurial'])
        const identity = (record: Record<string, unknown>) =>
          Object.fromEntries(Object.entries(record).filter(([key]) => !scheduling.has(key)))
        if (sameSyncValue(identity(change.before), identity(change.after))) target = 'retired:cards'
      }
      const { section, store } = syncStore(target)
      const prior = syncRow(snapshot, target, change.id)
      const recordKey = JSON.stringify([target, change.id])
      const unresolved = (conflictsByRecord.get(recordKey) ?? []).filter(
        (entry) => !entry.supersededBy,
      )
      const appliedRecordClock = appliedClockByRecord.get(recordKey)
      const resolves =
        unresolved.length > 0 &&
        dominates(event.clock, originalClock) &&
        (!appliedRecordClock || dominates(event.clock, appliedRecordClock)) &&
        unresolved.every((entry) => {
          const cause = eventById.get(entry.eventId)!
          return sequenceAt(event.clock, cause.deviceId) >= cause.sequence
        })
      if (resolves) for (const entry of unresolved) entry.supersededBy = event.id
      const conflictsBefore = conflicts.length
      const value = resolves
        ? change.after
        : merge(event, target, change.id, change.before, prior?.value ?? null, change.after)
      const addedConflicts = conflicts.slice(conflictsBefore)
      const preserveLocalPosition =
        !resolves &&
        prior !== undefined &&
        addedConflicts.length > 0 &&
        addedConflicts.every((entry) => entry.choice !== 'remote')
      const rows = Object.hasOwn(snapshot[section], store) ? snapshot[section][store]! : {}
      const nextRows = { ...rows }
      if (value === null) delete nextRows[change.id]
      else
        Object.defineProperty(nextRows, change.id, {
          value: {
            value,
            position: preserveLocalPosition
              ? prior.position
              : (change.position ?? prior?.position ?? Object.keys(rows).length),
          },
          enumerable: true,
          writable: true,
          configurable: true,
        })
      Object.defineProperty(snapshot[section], store, {
        value: nextRows,
        enumerable: true,
        writable: true,
        configurable: true,
      })
      const recordClock = appliedRecordClock ?? (Object.create(null) as SyncClock)
      recordClock[event.deviceId] = Math.max(
        sequenceAt(recordClock, event.deviceId),
        event.sequence,
      )
      appliedClockByRecord.set(recordKey, recordClock)
    }
    clock[event.deviceId] = event.sequence
    appliedIds.push(event.id)
    waiting.delete(event.id)
    const key = dependencyKey(event.deviceId, event.sequence)
    for (const id of dependents.get(key) ?? []) {
      const count = needed.get(id)! - 1
      needed.set(id, count)
      if (count === 0) readyPush(id)
    }
    dependents.delete(key)
  }
  // New history for an already retired owner stays readable in retirement,
  // rather than violating the active projection or silently disappearing.
  for (const [store, ownerStore, key] of [
    ['reviews', 'cards', 'cardId'],
    ['practices', 'cards', 'cardId'],
    ['attempts', 'practices', 'practiceId'],
  ] as const) {
    for (const [id, row] of Object.entries(snapshot.records[store] ?? {})) {
      const owner = (row.value as Record<string, unknown>)[key]
      if (
        typeof owner !== 'string' ||
        syncRow(snapshot, ownerStore, owner) ||
        !syncRow(snapshot, `retired:${ownerStore}`, owner)
      )
        continue
      const prior = syncRow(snapshot, `retired:${store}`, id)
      if (prior && !sameSyncValue(prior.value, row.value)) continue
      snapshot.retired[store] = { ...(snapshot.retired[store] ?? {}), [id]: row }
      delete snapshot.records[store]![id]
    }
  }
  normalizeSyncPositions(snapshot)
  try {
    validateSyncSnapshot(snapshot)
    const before = libraryFromSnapshot(input.snapshot),
      next = libraryFromSnapshot(snapshot)
    validateMaterialChanges(before, next)
    validateAutomationReceipts(before.automationReceipts, next.automationReceipts, () =>
      syncFailure('sync-immutable-receipt'),
    )
  } catch (issue) {
    const event = events.find((entry) => entry.id === appliedIds.at(-1))
    if (event) {
      const appliedSet = new Set(appliedIds)
      const affectedRecords = collectStructuralAffectedRecords(
        input.snapshot,
        snapshot,
        events.filter((entry) => appliedSet.has(entry.id)),
        issue,
      )
      conflict(
        event,
        'library',
        '',
        '',
        'structure',
        null,
        { eventIds: appliedIds.slice().sort(), state: syncFingerprint(input.snapshot) },
        { state: syncFingerprint(snapshot) },
        false,
        affectedRecords,
      )
    } else return syncFailure('sync-invalid-snapshot')
  }
  for (const id of Object.keys(choices))
    if (!conflictContents.has(id)) return syncFailure('sync-stale-choice')
  const pending = [...waiting.values()]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((event) => ({ eventId: event.id, missing: missing(event) }))
  const activeConflicts = conflicts.filter((entry) => !entry.supersededBy)
  const blocked = activeConflicts.some((entry) => !entry.resolvable || !entry.choice)
  const resolutionChanges: SyncChange[] = []
  const selected = new Set(
    activeConflicts
      .filter((entry) => entry.choice)
      .map((entry) => JSON.stringify([entry.store, entry.recordId])),
  )
  if (!blocked)
    for (const section of ['records', 'values', 'retired'] as const) {
      for (const store of new Set([
        ...Object.keys(remoteProjection[section]),
        ...Object.keys(snapshot[section]),
      ])) {
        const encoded = section === 'records' ? store : `${section}:${store}`
        const beforeRows = remoteProjection[section][store] ?? {},
          afterRows = snapshot[section][store] ?? {}
        for (const id of new Set([...Object.keys(beforeRows), ...Object.keys(afterRows)])) {
          const before = Object.hasOwn(beforeRows, id) ? beforeRows[id] : undefined
          const after = Object.hasOwn(afterRows, id) ? afterRows[id] : undefined
          if (
            sameSyncValue(before?.value ?? null, after?.value ?? null) &&
            before?.position === after?.position &&
            !selected.has(JSON.stringify([encoded, id]))
          )
            continue
          resolutionChanges.push({
            store: encoded,
            id,
            before: before?.value ?? null,
            after: after?.value ?? null,
            ...(after ? { position: after.position } : {}),
          })
        }
      }
    }
  return {
    snapshot: blocked ? cloneSyncSnapshot(input.snapshot) : snapshot,
    proposedSnapshot: snapshot,
    conflicts: activeConflicts,
    clock: blocked ? originalClock : clock,
    appliedIds: blocked ? [] : appliedIds,
    pending,
    blocked,
    resolutionChanges,
  }
}
