import {
  cardViews,
  workspaceLibrarySchema,
  librarySchema,
  cardSchema,
  reviewSchema,
  type Library,
  type MediaUpload,
  type SearchFilter,
} from '../core/model'
import {
  attemptSchema,
  hasAttemptBody,
  sameAttemptSummary,
  summarizeAttempt,
  type Attempt,
  type AttemptRecord,
} from '../core/practice-data'
import type {
  Snapshot,
  AutoBackup,
  BackupSummary,
  CardPage,
  CheckpointCreateInput,
  CheckpointCreateResult,
  CheckpointDeleteResult,
  CheckpointDiffResult,
  CheckpointExportPayload,
  CheckpointKind,
  CheckpointListResult,
  CheckpointPolicy,
  CheckpointPruneResult,
  CheckpointPruneRules,
  CheckpointUpdateInput,
  RetiredPurgeResult,
  StorageBreakdown,
} from '../core/storage'
import {
  DEFAULT_CHECKPOINT_POLICY,
  REASON_MANUAL,
  REASON_SCHEDULED,
  checkpointPolicySchema,
  checkpointPruneRulesSchema,
  checkpointRowBytes,
  classifyCheckpointReason,
  computeCheckpointDiff,
  normalizeCheckpointText,
  selectPruneCheckpointIds,
  selectRetainedCheckpointIds,
  utf8ByteLength,
  type CheckpointMetaRow,
} from '../core/checkpoints'
import { retiredNoteSchema, type RetiredNote } from '../core/retirement'
import {
  captureRetiredNote,
  retiredNoteIds,
  retiredSourceRisk,
  validateRetiredSources,
} from '../core/retired-updates'
import { prepareRetiredDocument } from '../core/retired-document'
import { compileSearch } from '../core/search'
import { available } from '../core/scheduler'
import { studySettings } from '../core/study-settings'
import { studyActivitySchema, studyEventSchema } from '../core/study-data'
import { validateSourceOrigins } from '../core/sources'
import { validateMaterialChanges } from '../core/material-data'
import { validateAutomationReceipts } from '../core/automation-data'
import { LocalizedError, msg } from '../i18n'
import { WorkspaceReadError } from './errors'
import type { BrowserWorkspaceSnapshot } from './workspace-reader'
import {
  checkSourceDraftVersion,
  sourceDraftSchema,
  type SourceDraft,
} from '../core/source-workbench'

export interface BrowserWorkspaceSource {
  snapshot: BrowserWorkspaceSnapshot
  media(id: string): Promise<Blob | undefined>
  attempts(ids: string[]): Promise<Attempt[]>
  retiredNotes?(ids?: string[]): Promise<RetiredNote[]>
  close(): void
}

/** A page-lifetime copy. File handles and the original SQLite never receive writes. */
export function createBrowserRepository(
  source: BrowserWorkspaceSource,
  onChange: () => void = () => {},
) {
  const scope = `local:web-workspace:${crypto.randomUUID()}`
  const original = source.snapshot.library
  const baselineMedia = new Map(original.media.map((item) => [item.id, item]))
  // A read-only trial can also undo a deletion saved by the desktop app.
  for (const entry of [
    ...(source.snapshot.operationHistory?.undo ?? []),
    ...(source.snapshot.operationHistory?.redo ?? []),
  ])
    for (const change of entry.changes)
      if (change.store === 'media')
        for (const value of [change.before, change.after])
          if (value) baselineMedia.set(value.id, value as Library['media'][number])
  let bodies = new WeakMap<AttemptRecord, Attempt>()
  const blobs = new Map<string, Blob>()
  const drafts = new Map<string, SourceDraft>(
    (source.snapshot.sourceDrafts ?? []).map((draft) => [
      draft.sourceId,
      sourceDraftSchema.parse({ ...draft, scope }),
    ]),
  )
  interface TrialBackup extends AutoBackup {
    kind: CheckpointKind
    label: string | null
    note: string | null
    pinned: boolean
    operationHistory?: OperationHistory
  }
  const backups: TrialBackup[] = []
  let policy: CheckpointPolicy = { ...DEFAULT_CHECKPOINT_POLICY }
  const retiredBaseline = new Map<string, RetiredNote>()
  const retiredLoaded = new Set<string>()
  let allRetiredLoaded = false
  const retired = new Map<string, RetiredNote | undefined>()
  const backupRetired = new Map<string, Map<string, RetiredNote | undefined>>()
  let current: Snapshot = {
    revision: source.snapshot.revision,
    library: original,
    operationHistory: source.snapshot.operationHistory,
  }
  let closed = false
  const check = (revision?: number) => {
    if (closed) throw new WorkspaceReadError('closed')
    if (revision !== undefined && revision !== current.revision)
      throw new LocalizedError(msg('学习库内容已变化，请重新载入。'))
  }
  async function media(id: string) {
    check()
    const blob = blobs.get(id) ?? (await source.media(id))
    check()
    return blob
  }
  async function expand(records: AttemptRecord[], signal?: AbortSignal) {
    signal?.throwIfAborted()
    check()
    const missing = records.filter((record) => !hasAttemptBody(record) && !bodies.has(record))
    const loaded = new Map<string, Attempt>()
    for (let offset = 0; offset < missing.length; offset += 128) {
      const batch = await source.attempts(missing.slice(offset, offset + 128).map((row) => row.id))
      for (const value of batch) loaded.set(value.id, attemptSchema.parse(value))
      check()
      signal?.throwIfAborted()
    }
    return records.map((record) => {
      const value = hasAttemptBody(record) ? record : (bodies.get(record) ?? loaded.get(record.id))
      if (!value || !sameAttemptSummary(record, value)) throw new WorkspaceReadError('invalid')
      bodies.set(record, value)
      return value
    })
  }
  async function loadRetired(ids?: string[]) {
    check()
    const missing = ids?.filter((id) => !retiredLoaded.has(id))
    if (allRetiredLoaded || missing?.length === 0) return
    const values: RetiredNote[] = []
    if (missing) {
      for (let offset = 0; offset < missing.length; offset += 128) {
        values.push(...((await source.retiredNotes?.(missing.slice(offset, offset + 128))) ?? []))
        check()
      }
    } else values.push(...((await source.retiredNotes?.()) ?? []))
    check()
    const seen = new Set<string>()
    for (const raw of values) {
      const value = retiredNoteSchema.parse(raw),
        id = value.note?.id ?? value.cards[0]?.noteId
      if (
        !id ||
        seen.has(id) ||
        (missing && !missing.includes(id)) ||
        value.attempts.some((attempt) => !hasAttemptBody(attempt))
      )
        throw new WorkspaceReadError('invalid')
      seen.add(id)
      retiredBaseline.set(id, value)
      retiredLoaded.add(id)
      for (const meta of value.media) baselineMedia.set(meta.id, meta)
    }
    for (const id of missing ?? []) retiredLoaded.add(id)
    if (!ids) allRetiredLoaded = true
  }
  function retiredValue(id: string) {
    return retired.has(id) ? retired.get(id) : retiredBaseline.get(id)
  }
  function pruneBlobs() {
    if (!blobs.size) return
    const used = new Set<string>()
    for (const meta of current.library.media) used.add(meta.id)
    for (const id of current.operationHistory?.mediaIds ?? []) used.add(id)
    for (const draft of drafts.values()) used.add(draft.mediaId)
    for (const entry of retired.values()) for (const meta of entry?.media ?? []) used.add(meta.id)
    for (const entry of backups) {
      for (const meta of entry.library.media) used.add(meta.id)
      const history = (entry as AutoBackup & { operationHistory?: OperationHistory })
        .operationHistory
      for (const id of history?.mediaIds ?? []) used.add(id)
    }
    for (const snapshot of backupRetired.values())
      for (const entry of snapshot.values())
        for (const meta of entry?.media ?? []) used.add(meta.id)
    for (const id of blobs.keys()) if (!used.has(id)) blobs.delete(id)
  }
  function toMetaRow(entry: TrialBackup): CheckpointMetaRow {
    return {
      id: entry.id,
      createdAt: entry.createdAt,
      revision: entry.revision,
      reason: entry.reason,
      kind: entry.kind,
      label: entry.label,
      note: entry.note,
      pinned: entry.pinned,
      cards: entry.library.cards.length,
      notes: entry.library.notes.length,
      sources: entry.library.sources.length,
    }
  }
  function backupEntryBytes(entry: TrialBackup): number {
    const retiredSnapshot = backupRetired.get(entry.id)
    const retiredSize = retiredSnapshot
      ? utf8ByteLength([...retiredSnapshot.values()].filter(Boolean))
      : 0
    return checkpointRowBytes(toMetaRow(entry)) + utf8ByteLength(entry.library) + retiredSize
  }
  function toSummary(entry: TrialBackup): BackupSummary {
    const meta = toMetaRow(entry)
    return {
      id: meta.id,
      createdAt: meta.createdAt,
      revision: meta.revision,
      reason: meta.reason,
      cards: meta.cards,
      notes: meta.notes,
      sources: meta.sources,
      kind: meta.kind,
      label: meta.label,
      note: meta.note,
      pinned: meta.pinned,
      estimatedPinnedBytes: meta.pinned ? backupEntryBytes(entry) : 0,
    }
  }
  function applyRetention(now = new Date()) {
    const keep = selectRetainedCheckpointIds(backups.map(toMetaRow), policy, now)
    let removed = 0
    for (let i = backups.length - 1; i >= 0; i--) {
      if (!keep.has(backups[i]!.id)) {
        const [expired] = backups.splice(i, 1)
        if (expired) backupRetired.delete(expired.id)
        removed += 1
      }
    }
    return removed > 0
  }
  function backup(reason: string, force: boolean, now = new Date()) {
    check()
    if (!force && policy.scheduledIntervalMinutes === 0) return false
    if (
      backups.some((entry) => entry.revision === current.revision) ||
      (!force &&
        backups[0] &&
        now.getTime() - new Date(backups[0].createdAt).getTime() <
          policy.scheduledIntervalMinutes * 60_000)
    )
      return false
    const id = crypto.randomUUID()
    const normalizedReason = reason === '自动备份' ? REASON_SCHEDULED : reason
    backups.unshift({
      ...current,
      id,
      createdAt: now.toISOString(),
      reason: normalizedReason,
      kind: classifyCheckpointReason(normalizedReason, force),
      label: null,
      note: null,
      pinned: false,
    })
    backupRetired.set(id, new Map(retired))
    return applyRetention(now)
  }
  return {
    scope: () => scope,
    async retiredNote(id: string): Promise<RetiredNote> {
      const revision = current.revision
      await loadRetired([id])
      check(revision)
      return retiredNoteSchema.parse({
        ...(retiredValue(id) ?? {
          note: null,
          document: null,
          cards: [],
          reviews: [],
          practices: [],
          attempts: [],
          media: [],
        }),
        revision,
      })
    },
    async retiredNotes(backupId?: string): Promise<RetiredNote[]> {
      const revision = current.revision
      await loadRetired()
      check(revision)
      const snapshot = backupId ? backups.find((entry) => entry.id === backupId) : current
      const overrides = backupId ? backupRetired.get(backupId) : retired
      if (!snapshot || !overrides) throw new WorkspaceReadError('invalid')
      const values = new Map(retiredBaseline)
      for (const [id, value] of overrides) {
        if (value) values.set(id, value)
        else values.delete(id)
      }
      return [...values.values()].map((value) =>
        retiredNoteSchema.parse({ ...value, revision: snapshot.revision }),
      )
    },
    async load(): Promise<Snapshot> {
      check()
      return current
    },
    async save(
      library: Library,
      expectedRevision: number,
      options: {
        assets?: MediaUpload[]
        reason?: string
        consumeCardDraft?: string
        consumeSourceDraft?: string
        operationHistory?: OperationHistory
        retired?: RetiredNote[]
        skipCheckpoint?: boolean
      } = {},
    ): Promise<Snapshot> {
      check(expectedRevision)
      const operationHistory =
        options.operationHistory === undefined
          ? current.operationHistory
          : parseOperationHistory(options.operationHistory)
      if (options.consumeCardDraft) throw new WorkspaceReadError('invalid')
      const consumedDraft = options.consumeSourceDraft
        ? [...drafts.values()].find((draft) => draft.id === options.consumeSourceDraft)
        : undefined
      if (options.consumeSourceDraft && !consumedDraft) throw new WorkspaceReadError('invalid')
      const before = current.library
      validateMaterialChanges(before, library)
      if (before.automationReceipts !== library.automationReceipts)
        validateAutomationReceipts(
          before.automationReceipts,
          library.automationReceipts,
          (message) => {
            throw new Error(message)
          },
        )
      const progressOnly =
        (
          [
            'decks',
            'notes',
            'media',
            'savedSearches',
            'sources',
            'practices',
            'attempts',
            'materialReceipts',
            'automationReceipts',
            'materialFolders',
            'materialCollections',
            'sourceConnections',
            'sourceCandidates',
            'studySettings',
            'fsrsModels',
          ] as const
        ).every((key) => library[key] === before[key]) &&
        library.cards.length === before.cards.length
      let next = library
      const retiredUpdates = new Map<string, RetiredNote | undefined>()
      if (progressOnly) {
        for (const key of ['studyActivity', 'studyEvents'] as const) {
          if (library[key] === before[key]) continue
          if (library[key].length > 500_000) throw new WorkspaceReadError('limit')
          const ids = new Set<string>(),
            previous = new Set<unknown>(before[key])
          for (const record of library[key]) {
            if (ids.has(record.id)) throw new WorkspaceReadError('invalid')
            ids.add(record.id)
            if (!previous.has(record))
              (key === 'studyActivity' ? studyActivitySchema : studyEventSchema).parse(record)
          }
        }
        const previous = new Map(before.cards.map((card) => [card.id, card]))
        const ids = new Set<string>()
        for (const card of library.cards) {
          const prior = previous.get(card.id)
          if (
            !prior ||
            prior.noteId !== card.noteId ||
            prior.variant !== card.variant ||
            ids.has(card.id)
          )
            throw new WorkspaceReadError('invalid')
          ids.add(card.id)
          if (prior !== card) cardSchema.parse(card)
        }
        if (library.reviews.length > 500_000) throw new WorkspaceReadError('limit')
        // Grading appends a review; undo removes one. No code bodies or media reads here.
        const old = new Set(before.reviews)
        const reviewIds = new Set<string>()
        for (const review of library.reviews) {
          if (reviewIds.has(review.id)) throw new WorkspaceReadError('invalid')
          reviewIds.add(review.id)
          if (!old.has(review)) {
            reviewSchema.parse(review)
            if (
              !ids.has(review.cardId) ||
              (review.practiceId &&
                !library.practices.some(
                  (practice) =>
                    practice.id === review.practiceId && practice.cardId === review.cardId,
                ))
            )
              throw new WorkspaceReadError('invalid')
          }
        }
      } else next = workspaceLibrarySchema.parse(library)
      if (options.retired !== undefined) {
        await loadRetired()
        for (const id of new Set([...retiredBaseline.keys(), ...retired.keys()]))
          retiredUpdates.set(id, undefined)
        const incoming = new Set<string>()
        for (const raw of options.retired) {
          const value = retiredNoteSchema.parse(raw),
            id = value.note?.id ?? value.cards[0]?.noteId
          if (!id || incoming.has(id) || value.attempts.some((attempt) => !hasAttemptBody(attempt)))
            throw new WorkspaceReadError('invalid')
          incoming.add(id)
          retiredUpdates.set(id, { ...value, revision: expectedRevision + 1 })
        }
      } else if (!progressOnly) {
        const ids = [...retiredNoteIds(before, next)]
        await loadRetired(ids)
        for (const id of ids) {
          const prior = retiredValue(id),
            note = before.notes.find((entry) => entry.id === id),
            document =
              prior?.document && note
                ? await prepareRetiredDocument(note, prior.document, media)
                : undefined
          retiredUpdates.set(
            id,
            await captureRetiredNote(
              before,
              next,
              id,
              prior,
              expectedRevision + 1,
              async (attemptId) => {
                const record = before.attempts.find((attempt) => attempt.id === attemptId)
                if (!record) throw new WorkspaceReadError('invalid')
                return (await expand([record]))[0]!
              },
              document,
            ),
          )
        }
      }
      if (options.retired === undefined && retiredSourceRisk(before, next)) {
        await loadRetired()
        const values = new Map(retiredBaseline)
        for (const [id, value] of [...retired, ...retiredUpdates]) {
          if (value) values.set(id, value)
          else values.delete(id)
        }
        validateRetiredSources(before, next, [...values.values()])
      }
      const uploads = new Map<string, Blob>()
      if (next.media !== before.media || options.assets?.length || retiredUpdates.size) {
        const retainedMedia = new Map(next.media.map((meta) => [meta.id, meta]))
        for (const value of retiredUpdates.values())
          for (const meta of value?.media ?? []) {
            const existing = retainedMedia.get(meta.id)
            if (existing && (existing.type !== meta.type || existing.size !== meta.size))
              throw new WorkspaceReadError('invalid')
            retainedMedia.set(meta.id, meta)
          }
        for (const asset of options.assets ?? []) {
          const meta = retainedMedia.get(asset.meta.id)
          if (!meta) continue
          if (uploads.has(meta.id) || blobs.has(meta.id) || baselineMedia.has(meta.id))
            throw new LocalizedError(msg('媒体 ID 冲突，未覆盖已有文件。'))
          if (asset.blob.size !== meta.size || asset.blob.type !== meta.type)
            throw new WorkspaceReadError('invalid')
          uploads.set(meta.id, asset.blob)
        }
        for (const meta of retainedMedia.values()) {
          const baseline = baselineMedia.get(meta.id)
          const blob = uploads.get(meta.id) ?? blobs.get(meta.id)
          if (
            blob
              ? blob.size !== meta.size || blob.type !== meta.type
              : !baseline || baseline.size !== meta.size || baseline.type !== meta.type
          )
            throw new WorkspaceReadError('invalid')
        }
      }
      if (next.sources !== before.sources) {
        const priorSources = new Map(before.sources.map((row) => [row.id, row]))
        const changedSources = new Set(
          next.sources
            .filter((source) => {
              const prior = priorSources.get(source.id)
              return (
                !prior ||
                prior.mediaId !== source.mediaId ||
                prior.format !== source.format ||
                prior.characters !== source.characters ||
                prior.kind !== source.kind ||
                JSON.stringify(prior.origin) !== JSON.stringify(source.origin)
              )
            })
            .map((source) => source.id),
        )
        if (changedSources.size)
          await validateSourceOrigins(
            next,
            changedSources,
            async (id) => uploads.get(id) ?? media(id),
          )
      }
      if (next.attempts !== before.attempts) {
        const oldAttempts = new Map(before.attempts.map((row) => [row.id, row]))
        next = {
          ...next,
          attempts: next.attempts.map((attempt) => {
            if (hasAttemptBody(attempt)) {
              const full = attemptSchema.parse(attempt),
                summary = summarizeAttempt(full)
              bodies.set(summary, full)
              return summary
            }
            const prior = oldAttempts.get(attempt.id)
            if (!prior || !sameAttemptSummary(prior, attempt))
              throw new WorkspaceReadError('invalid')
            const full = bodies.get(prior)
            if (full) bodies.set(attempt, full)
            return attempt
          }),
        }
      }
      check(expectedRevision)
      const expired = options.skipCheckpoint
        ? false
        : backup(options.reason ?? REASON_SCHEDULED, Boolean(options.reason))
      for (const [id, blob] of uploads) blobs.set(id, blob)
      for (const [id, value] of retiredUpdates) retired.set(id, value)
      current = { revision: expectedRevision + 1, library: next, operationHistory }
      if (consumedDraft) drafts.delete(consumedDraft.sourceId)
      if (
        expired ||
        next.media !== before.media ||
        retiredUpdates.size > 0 ||
        options.operationHistory !== undefined ||
        consumedDraft
      )
        pruneBlobs()
      onChange()
      return current
    },
    async getAttempt(id: string, expectedRevision = current.revision, signal?: AbortSignal) {
      check(expectedRevision)
      const record = current.library.attempts.find((entry) => entry.id === id)
      if (!record) throw new LocalizedError(msg('提交记录已不存在，请刷新后重试。'))
      const [body] = await expand([record], signal)
      check(expectedRevision)
      return body!
    },
    async readAttemptBatch(offset: number, expectedRevision: number, signal?: AbortSignal) {
      check(expectedRevision)
      const records = current.library.attempts.slice(offset, offset + 128)
      const result = await expand(records, signal)
      check(expectedRevision)
      return result
    },
    async completeLibrary() {
      check()
      const snapshot = current
      const attempts = await expand(snapshot.library.attempts)
      check(snapshot.revision)
      return librarySchema.parse({ ...snapshot.library, attempts })
    },
    async backupNow(force = false, now = new Date()) {
      if (backup(force ? REASON_MANUAL : REASON_SCHEDULED, force, now)) pruneBlobs()
    },
    async createCheckpoint(
      input: CheckpointCreateInput = {},
      now = new Date(),
    ): Promise<CheckpointCreateResult> {
      check()
      const label = normalizeCheckpointText(input.label, 120)
      const note = normalizeCheckpointText(input.note, 1000)
      const pinned = Boolean(input.pinned)
      const existing = backups.find((entry) => entry.revision === current.revision)
      if (existing) return { created: false, checkpoint: toSummary(existing) }
      const id = crypto.randomUUID()
      const entry: TrialBackup = {
        ...current,
        id,
        createdAt: now.toISOString(),
        reason: REASON_MANUAL,
        kind: 'manual',
        label,
        note,
        pinned,
      }
      backups.unshift(entry)
      backupRetired.set(id, new Map(retired))
      if (applyRetention(now)) pruneBlobs()
      return { created: true, checkpoint: toSummary(entry) }
    },
    async listBackups(): Promise<BackupSummary[]> {
      check()
      return backups.map(toSummary)
    },
    async listCheckpoints(): Promise<CheckpointListResult> {
      check()
      const totalHistoryBytes = backups.reduce((sum, entry) => sum + backupEntryBytes(entry), 0)
      return {
        checkpoints: backups.map(toSummary),
        totalHistoryBytes,
        policy: { ...policy },
      }
    },
    async updateCheckpoint(input: CheckpointUpdateInput): Promise<BackupSummary> {
      check()
      if (
        !input.id ||
        (input.label === undefined && input.note === undefined && input.pinned === undefined)
      )
        throw new Error('invalid-data')
      const entry = backups.find((item) => item.id === input.id)
      if (!entry) throw new LocalizedError(msg('该快照已被清理，请重新打开备份列表。'))
      if (input.label !== undefined) entry.label = normalizeCheckpointText(input.label, 120)
      if (input.note !== undefined) entry.note = normalizeCheckpointText(input.note, 1000)
      if (input.pinned !== undefined) entry.pinned = Boolean(input.pinned)
      return toSummary(entry)
    },
    async deleteCheckpoints(ids: string[]): Promise<CheckpointDeleteResult> {
      check()
      if (!ids.length || ids.length > 500 || new Set(ids).size !== ids.length)
        throw new Error('invalid-data')
      const targetSet = new Set(ids)
      let deleted = 0
      let freedBytes = 0
      for (let i = backups.length - 1; i >= 0; i--) {
        const entry = backups[i]!
        if (targetSet.has(entry.id)) {
          freedBytes += backupEntryBytes(entry)
          backups.splice(i, 1)
          backupRetired.delete(entry.id)
          deleted += 1
        }
      }
      if (deleted > 0) pruneBlobs()
      return { deleted, freedBytes }
    },
    async pruneCheckpoints(
      rules: CheckpointPruneRules,
      dryRun = false,
      now = new Date(),
    ): Promise<CheckpointPruneResult> {
      check()
      const parsed = checkpointPruneRulesSchema.parse(rules)
      const matchedIds = selectPruneCheckpointIds(backups.map(toMetaRow), parsed, now)
      const targetSet = new Set(matchedIds)
      let freedBytes = 0
      for (const entry of backups) {
        if (targetSet.has(entry.id)) freedBytes += backupEntryBytes(entry)
      }
      if (!dryRun && matchedIds.length > 0) {
        for (let i = backups.length - 1; i >= 0; i--) {
          const entry = backups[i]!
          if (targetSet.has(entry.id)) {
            backups.splice(i, 1)
            backupRetired.delete(entry.id)
          }
        }
        pruneBlobs()
      }
      return { ids: matchedIds, deleted: matchedIds.length, freedBytes, dryRun }
    },
    async diffCheckpoint(id: string, offset = 0, limit = 50): Promise<CheckpointDiffResult> {
      check()
      const entry = backups.find((item) => item.id === id)
      if (!entry) throw new LocalizedError(msg('该快照已被清理，请重新打开备份列表。'))
      return computeCheckpointDiff(entry.library, current.library, offset, limit)
    },
    async exportCheckpoint(id: string): Promise<CheckpointExportPayload> {
      check()
      const entry = backups.find((item) => item.id === id)
      if (!entry) throw new LocalizedError(msg('该快照已被清理，请重新打开备份列表。'))
      const [library, retiredEntries] = await Promise.all([
        this.getBackup(id),
        this.retiredNotes(id).catch(() => [] as RetiredNote[]),
      ])
      return { checkpoint: toSummary(entry), library, retired: retiredEntries }
    },
    async getCheckpointPolicy(): Promise<CheckpointPolicy> {
      check()
      return { ...policy }
    },
    async setCheckpointPolicy(next: CheckpointPolicy): Promise<CheckpointPolicy> {
      check()
      policy = { ...checkpointPolicySchema.parse(next) }
      return { ...policy }
    },
    async getStorageBreakdown(): Promise<StorageBreakdown> {
      check()
      const libBytes = utf8ByteLength(current.library)
      const historyBytes = backups.reduce((sum, entry) => sum + backupEntryBytes(entry), 0)
      const retiredMap = new Map(retiredBaseline)
      for (const [id, value] of retired) {
        if (value) retiredMap.set(id, value)
        else retiredMap.delete(id)
      }
      let retiredBytes = 0
      for (const value of retiredMap.values()) retiredBytes += utf8ByteLength(value)
      const mediaSizes = new Map<string, number>()
      for (const meta of baselineMedia.values()) mediaSizes.set(meta.id, meta.size)
      for (const meta of current.library.media) mediaSizes.set(meta.id, meta.size)
      for (const [id, blob] of blobs) mediaSizes.set(id, blob.size)
      let attachmentsBytes = 0
      for (const size of mediaSizes.values()) attachmentsBytes += size
      return {
        dbBytes: libBytes + historyBytes + retiredBytes,
        historyBytes,
        attachmentsBytes,
        retiredBytes,
        trashBytes: 0,
      }
    },
    async purgeRetiredNotes(ids: string[]): Promise<RetiredPurgeResult> {
      check()
      if (!ids.length || ids.length > 500 || new Set(ids).size !== ids.length)
        throw new Error('invalid-data')
      for (const id of ids) {
        if (current.library.notes.some((note) => note.id === id))
          throw new LocalizedError(msg('学习库内容已变化，请重新载入。'))
      }
      await loadRetired(ids)
      check()
      let purged = 0
      let freedBytes = 0
      for (const id of ids) {
        const value = retiredValue(id)
        if (value) {
          freedBytes += utf8ByteLength(value)
          retired.set(id, undefined)
          purged += 1
        }
      }
      if (purged > 0) {
        pruneBlobs()
        onChange()
      }
      return { purged, freedBytes }
    },
    async getBackup(id: string): Promise<Library> {
      check()
      const entry = backups.find((item) => item.id === id)
      if (!entry) throw new LocalizedError(msg('该快照已被清理，请重新打开备份列表。'))
      return librarySchema.parse({
        ...entry.library,
        attempts: await expand(entry.library.attempts),
      })
    },
    async queryCards(
      filter: SearchFilter,
      page = 1,
      now = new Date(),
      includeStudy = true,
      signal?: AbortSignal,
    ): Promise<CardPage> {
      check()
      signal?.throwIfAborted()
      const settings = studySettings(current.library)
      const matches = compileSearch(current.library.decks, filter, now, settings)
      const cards = cardViews(current.library).filter(matches)
      const eligible = includeStudy ? cards.filter((card) => available(card, now, settings)) : []
      const offset = (Math.max(1, page) - 1) * 50
      return {
        cards: cards.slice(offset, offset + 50),
        total: cards.length,
        eligible: eligible.length,
        studyIds: eligible.slice(0, 500).map((card) => card.id),
      }
    },
    getMedia: media,
    async readSourceProperties(sourceId: string) {
      check()
      if (!current.library.sources.some((source) => source.id === sourceId))
        throw new WorkspaceReadError('invalid')
      return source.snapshot.sourceProperties?.[sourceId] ?? ''
    },
    async readSourceDraft(sourceId: string) {
      check()
      const draft = drafts.get(sourceId)
      return draft ? sourceDraftSchema.parse(draft) : undefined
    },
    async writeSourceDraft(input: SourceDraft) {
      check()
      const draft = sourceDraftSchema.parse(input)
      if (draft.scope !== scope) throw new WorkspaceReadError('invalid')
      checkSourceDraftVersion(
        current.library.sources.find((source) => source.id === draft.sourceId),
        draft,
      )
      if (!drafts.has(draft.sourceId) && drafts.size >= 50)
        throw new Error('材料草稿已达到 50 份上限。')
      drafts.set(draft.sourceId, draft)
      onChange()
    },
    async discardSourceDraft(sourceId: string, id: string) {
      check()
      if (drafts.get(sourceId)?.id === id) {
        drafts.delete(sourceId)
        pruneBlobs()
        onChange()
      }
    },
    async close() {
      if (closed) return
      closed = true
      source.close()
      bodies = new WeakMap()
      blobs.clear()
      drafts.clear()
      backups.splice(0)
      retired.clear()
      retiredBaseline.clear()
      retiredLoaded.clear()
      backupRetired.clear()
    },
  }
}
import { parseOperationHistory, type OperationHistory } from '../core/operation-history'
