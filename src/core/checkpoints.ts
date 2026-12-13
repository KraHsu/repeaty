import { z } from 'zod'
import type { Library } from './model'
import type { RetiredNote } from './retirement'

export const REASON_MANUAL = '手动快照'
export const REASON_SCHEDULED = '定时快照'

const encoder = new TextEncoder()

export const checkpointKindSchema = z.enum(['manual', 'scheduled', 'operation', 'safety'])
export type CheckpointKind = z.infer<typeof checkpointKindSchema>

export const checkpointPolicySchema = z.object({
  scheduledIntervalMinutes: z.union([z.literal(0), z.literal(15), z.literal(30), z.literal(60)]),
  keepOperationCount: z.number().int().min(0).max(500),
  keepOperationDays: z.number().int().min(0).max(3650),
  keepScheduledHourlyHours: z.number().int().min(0).max(168),
  keepScheduledDailyDays: z.number().int().min(0).max(365),
})
export type CheckpointPolicy = z.infer<typeof checkpointPolicySchema>

export const DEFAULT_CHECKPOINT_POLICY: CheckpointPolicy = {
  scheduledIntervalMinutes: 30,
  keepOperationCount: 20,
  keepOperationDays: 7,
  keepScheduledHourlyHours: 24,
  keepScheduledDailyDays: 7,
}

export const backupSummarySchema = z.object({
  id: z.string(),
  createdAt: z.string(),
  revision: z.number().int(),
  reason: z.string(),
  cards: z.number().int().nonnegative(),
  notes: z.number().int().nonnegative(),
  sources: z.number().int().nonnegative().default(0),
  kind: checkpointKindSchema.default('operation'),
  label: z.string().nullable().default(null),
  note: z.string().nullable().default(null),
  pinned: z.boolean().default(false),
  estimatedPinnedBytes: z.number().int().nonnegative().default(0),
})
export type BackupSummary = z.infer<typeof backupSummarySchema>

export const checkpointListSchema = z.object({
  checkpoints: z.array(backupSummarySchema),
  totalHistoryBytes: z.number().int().nonnegative(),
  policy: checkpointPolicySchema,
})
export type CheckpointListResult = z.infer<typeof checkpointListSchema>

export interface CheckpointCreateInput {
  label?: string | null
  note?: string | null
  pinned?: boolean
}

export const checkpointCreateResultSchema = z.object({
  created: z.boolean(),
  checkpoint: backupSummarySchema,
})
export type CheckpointCreateResult = z.infer<typeof checkpointCreateResultSchema>

export interface CheckpointUpdateInput {
  id: string
  label?: string | null
  note?: string | null
  pinned?: boolean
}

export const checkpointDeleteResultSchema = z.object({
  deleted: z.number().int().nonnegative(),
  freedBytes: z.number().int().nonnegative(),
})
export type CheckpointDeleteResult = z.infer<typeof checkpointDeleteResultSchema>

export const checkpointPruneRulesSchema = z.object({
  unpinnedOperations: z.boolean().optional(),
  olderThanDays: z.number().int().min(1).max(3650).nullable().optional(),
  keepRecentScheduled: z.number().int().min(0).max(1000).nullable().optional(),
})
export type CheckpointPruneRules = z.infer<typeof checkpointPruneRulesSchema>

export const checkpointPruneResultSchema = z.object({
  ids: z.array(z.string()),
  deleted: z.number().int().nonnegative(),
  freedBytes: z.number().int().nonnegative(),
  dryRun: z.boolean().default(false),
})
export type CheckpointPruneResult = z.infer<typeof checkpointPruneResultSchema>

export const checkpointDiffCountsSchema = z.object({
  decks: z.number().int().nonnegative(),
  notes: z.number().int().nonnegative(),
  cards: z.number().int().nonnegative(),
  sources: z.number().int().nonnegative(),
  reviews: z.number().int().nonnegative(),
})
export type CheckpointDiffCounts = z.infer<typeof checkpointDiffCountsSchema>

export const checkpointDiffNoteSchema = z.object({
  id: z.string(),
  deckId: z.string(),
  front: z.string(),
  back: z.string(),
  updatedAt: z.string(),
  beforeFront: z.string().optional(),
  afterFront: z.string().optional(),
  changedFields: z.array(z.string()).optional(),
})
export type CheckpointDiffNote = z.infer<typeof checkpointDiffNoteSchema>

export const checkpointDiffResultSchema = z.object({
  snapshotCounts: checkpointDiffCountsSchema,
  currentCounts: checkpointDiffCountsSchema,
  addedNotes: z.array(checkpointDiffNoteSchema),
  removedNotes: z.array(checkpointDiffNoteSchema),
  modifiedNotes: z.array(checkpointDiffNoteSchema),
  totalChanged: z.number().int().nonnegative(),
  addedCount: z.number().int().nonnegative().optional(),
  removedCount: z.number().int().nonnegative().optional(),
  modifiedCount: z.number().int().nonnegative().optional(),
  hasMore: z.boolean().optional(),
})
export type CheckpointDiffResult = z.infer<typeof checkpointDiffResultSchema>

export interface CheckpointExportPayload {
  checkpoint: BackupSummary
  library: Library
  retired: RetiredNote[]
}

export const storageBreakdownSchema = z.object({
  dbBytes: z.number().int().nonnegative(),
  historyBytes: z.number().int().nonnegative(),
  attachmentsBytes: z.number().int().nonnegative(),
  retiredBytes: z.number().int().nonnegative(),
  trashBytes: z.number().int().nonnegative(),
})
export type StorageBreakdown = z.infer<typeof storageBreakdownSchema>

export const retiredPurgeResultSchema = z.object({
  purged: z.number().int().nonnegative(),
  freedBytes: z.number().int().nonnegative(),
})
export type RetiredPurgeResult = z.infer<typeof retiredPurgeResultSchema>

export function utf8ByteLength(value: unknown): number {
  if (typeof value === 'string') return encoder.encode(value).byteLength
  if (value === null || value === undefined) return 0
  return encoder.encode(JSON.stringify(value)).byteLength
}

export function normalizeCheckpointText(
  value: string | null | undefined,
  maxChars: number,
): string | null {
  if (value === null || value === undefined) return null
  const trimmed = value.trim()
  if (!trimmed) return null
  if ([...trimmed].length > maxChars) throw new Error('invalid-data')
  return trimmed
}

export function classifyCheckpointReason(reason: string, force = false): CheckpointKind {
  if (reason === REASON_MANUAL) return 'manual'
  if (reason === REASON_SCHEDULED || reason === '自动备份') return 'scheduled'
  if (
    reason === '恢复快照前' ||
    reason === '恢复备份前' ||
    reason === '升级前快照' ||
    reason === '自动化修改前'
  )
    return 'safety'
  return force ? 'operation' : 'scheduled'
}

export interface CheckpointMetaRow {
  id: string
  revision: number
  createdAt: string
  reason: string
  kind: CheckpointKind
  label: string | null
  note: string | null
  pinned: boolean
  cards: number
  notes: number
  sources: number
  legacy?: boolean
}

export function checkpointRowBytes(row: CheckpointMetaRow): number {
  return (
    utf8ByteLength(row.id) +
    utf8ByteLength(row.createdAt) +
    utf8ByteLength(row.reason) +
    utf8ByteLength(row.kind) +
    utf8ByteLength(row.label) +
    utf8ByteLength(row.note)
  )
}

function utcHourKey(date: Date): string {
  const y = date.getUTCFullYear()
  const m = String(date.getUTCMonth() + 1).padStart(2, '0')
  const d = String(date.getUTCDate()).padStart(2, '0')
  const h = date.getUTCHours()
  return `${y}-${m}-${d}-${h}`
}

function utcDayKey(date: Date): string {
  const y = date.getUTCFullYear()
  const m = String(date.getUTCMonth() + 1).padStart(2, '0')
  const d = String(date.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/** Bucketed auto-retention matching crates/workspace-store/src/records/checkpoint.rs. */
export function selectRetainedCheckpointIds(
  rows: readonly CheckpointMetaRow[],
  policy: CheckpointPolicy,
  now = new Date(),
): Set<string> {
  const sorted = [...rows].sort(
    (a, b) => b.revision - a.revision || b.createdAt.localeCompare(a.createdAt),
  )
  const keep = new Set<string>()
  let opKept = 0
  let safetyKept = 0
  const hourlyBuckets = new Set<string>()
  const dailyBuckets = new Set<string>()
  const nowMs = now.getTime()
  const opDayMs = policy.keepOperationDays * 86_400_000

  for (const row of sorted) {
    if (row.pinned || row.kind === 'manual') {
      keep.add(row.id)
      continue
    }
    const time = new Date(row.createdAt)
    const timeMs = time.getTime()
    if (Number.isNaN(timeMs)) {
      keep.add(row.id)
      continue
    }
    const ageMs = nowMs - timeMs
    if (row.kind === 'operation') {
      const withinDays = policy.keepOperationDays > 0 && (timeMs > nowMs || ageMs <= opDayMs)
      if (opKept < policy.keepOperationCount && withinDays) {
        keep.add(row.id)
        opKept += 1
      }
    } else if (row.kind === 'safety') {
      const safetyCap = Math.min(policy.keepOperationCount, 10)
      const withinDays = policy.keepOperationDays > 0 && (timeMs > nowMs || ageMs <= opDayMs)
      if (safetyKept < safetyCap && withinDays) {
        keep.add(row.id)
        safetyKept += 1
      }
    } else {
      if (timeMs > nowMs) {
        keep.add(row.id)
        continue
      }
      const hourKey = utcHourKey(time)
      const dayKey = utcDayKey(time)
      const withinHourly =
        policy.keepScheduledHourlyHours > 0 && ageMs <= policy.keepScheduledHourlyHours * 3_600_000
      let retain = false
      if (withinHourly && ageMs < 3_600_000) {
        retain = true
        if (hourlyBuckets.size < policy.keepScheduledHourlyHours) hourlyBuckets.add(hourKey)
        if (dailyBuckets.size < policy.keepScheduledDailyDays) dailyBuckets.add(dayKey)
      } else {
        if (
          withinHourly &&
          hourlyBuckets.size < policy.keepScheduledHourlyHours &&
          !hourlyBuckets.has(hourKey)
        ) {
          hourlyBuckets.add(hourKey)
          retain = true
        }
        if (dailyBuckets.size < policy.keepScheduledDailyDays && !dailyBuckets.has(dayKey)) {
          dailyBuckets.add(dayKey)
          retain = true
        }
      }
      if (retain) keep.add(row.id)
    }
  }
  return keep
}

/** Explicit manual prune rule matching (pinned snapshots are ALWAYS skipped). */
export function selectPruneCheckpointIds(
  rows: readonly CheckpointMetaRow[],
  rules: CheckpointPruneRules,
  now = new Date(),
): string[] {
  const parsed = checkpointPruneRulesSchema.parse(rules)
  const sorted = [...rows].sort(
    (a, b) => b.revision - a.revision || b.createdAt.localeCompare(a.createdAt),
  )
  const matched = new Set<string>()
  const nowMs = now.getTime()
  let scheduledSeen = 0
  for (const row of sorted) {
    if (row.pinned) continue
    if (parsed.unpinnedOperations && row.kind === 'operation') {
      matched.add(row.id)
    }
    if (parsed.olderThanDays != null) {
      const timeMs = new Date(row.createdAt).getTime()
      if (!Number.isNaN(timeMs) && nowMs - timeMs > parsed.olderThanDays * 86_400_000) {
        matched.add(row.id)
      }
    }
    if (parsed.keepRecentScheduled != null && row.kind === 'scheduled') {
      if (scheduledSeen >= parsed.keepRecentScheduled) {
        matched.add(row.id)
      }
      scheduledSeen += 1
    }
  }
  return sorted.filter((row) => matched.has(row.id)).map((row) => row.id)
}

/** Accurate reverse-delta space accounting strictly by new MIN(revision). */
export function computeFreedHistoryBytes(
  rows: readonly CheckpointMetaRow[],
  deleteIds: ReadonlySet<string>,
  revBytes: ReadonlyMap<number, number>,
  legacyBytes?: ReadonlyMap<string, number>,
): number {
  if (!deleteIds.size) return 0
  let rowBytes = 0
  let remainingMin: number | undefined
  for (const row of rows) {
    if (deleteIds.has(row.id)) {
      rowBytes += checkpointRowBytes(row)
      if (row.legacy && legacyBytes) rowBytes += legacyBytes.get(row.id) ?? 0
    } else if (!row.legacy) {
      remainingMin =
        remainingMin === undefined ? row.revision : Math.min(remainingMin, row.revision)
    }
  }
  let historyFreed = 0
  for (const [rev, bytes] of revBytes) {
    if (remainingMin === undefined || rev <= remainingMin) historyFreed += bytes
  }
  return rowBytes + historyFreed
}

export function computeEstimatedPinnedBytes(
  row: CheckpointMetaRow,
  allRows: readonly CheckpointMetaRow[],
  revBytes: ReadonlyMap<number, number>,
): number {
  if (!row.pinned || row.legacy) return 0
  let hasOlder = false
  let nextOlder: number | undefined
  for (const other of allRows) {
    if (other.id === row.id || other.legacy) continue
    if (other.revision < row.revision) {
      hasOlder = true
      break
    }
    nextOlder = nextOlder === undefined ? other.revision : Math.min(nextOlder, other.revision)
  }
  if (hasOlder) return 0
  let total = 0
  for (const [rev, bytes] of revBytes) {
    if (nextOlder === undefined || rev <= nextOlder) total += bytes
  }
  return total
}

function truncatePreview(text: string, maxChars = 240): string {
  const chars = [...text]
  return chars.length > maxChars ? `${chars.slice(0, maxChars).join('')}…` : text
}

const COMPARE_NOTE_FIELDS = [
  'deckId',
  'type',
  'format',
  'front',
  'back',
  'tags',
  'frontMedia',
  'backMedia',
  'inlineMedia',
  'excerpt',
  'plugin',
  'studyPriority',
] as const

export function computeCheckpointDiff(
  snapshot: Library,
  current: Library,
  offset = 0,
  limit = 50,
): CheckpointDiffResult {
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset > 1_000_000 ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 200
  ) {
    throw new Error('invalid-data')
  }
  const counts = (lib: Library): CheckpointDiffCounts => ({
    decks: lib.decks.length,
    notes: lib.notes.length,
    cards: lib.cards.length,
    sources: lib.sources.length,
    reviews: lib.reviews.length,
  })
  const snapNotes = new Map(snapshot.notes.map((n) => [n.id, n]))
  const currNotes = new Map(current.notes.map((n) => [n.id, n]))
  const modified: CheckpointDiffNote[] = []
  const added: CheckpointDiffNote[] = []
  const removed: CheckpointDiffNote[] = []

  for (const [noteId, curr] of currNotes) {
    const snap = snapNotes.get(noteId)
    if (snap) {
      const changedFields = COMPARE_NOTE_FIELDS.filter(
        (field) => JSON.stringify(snap[field] ?? null) !== JSON.stringify(curr[field] ?? null),
      )
      if (changedFields.length) {
        modified.push({
          id: noteId,
          deckId: curr.deckId,
          front: truncatePreview(curr.front),
          back: truncatePreview(curr.back),
          beforeFront: truncatePreview(snap.front),
          afterFront: truncatePreview(curr.front),
          updatedAt: curr.updatedAt,
          changedFields: [...changedFields],
        })
      }
    } else {
      added.push({
        id: noteId,
        deckId: curr.deckId,
        front: truncatePreview(curr.front),
        back: truncatePreview(curr.back),
        updatedAt: curr.updatedAt,
      })
    }
  }
  for (const [noteId, snap] of snapNotes) {
    if (!currNotes.has(noteId)) {
      removed.push({
        id: noteId,
        deckId: snap.deckId,
        front: truncatePreview(snap.front),
        back: truncatePreview(snap.back),
        updatedAt: snap.updatedAt,
      })
    }
  }
  const sortNotes = (items: CheckpointDiffNote[]) =>
    items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))
  sortNotes(modified)
  sortNotes(added)
  sortNotes(removed)

  const combined: Array<{ kind: 'modified' | 'added' | 'removed'; item: CheckpointDiffNote }> = [
    ...modified.map((item) => ({ kind: 'modified' as const, item })),
    ...added.map((item) => ({ kind: 'added' as const, item })),
    ...removed.map((item) => ({ kind: 'removed' as const, item })),
  ]
  const totalChanged = combined.length
  const page = combined.slice(offset, offset + limit)
  const modifiedNotes: CheckpointDiffNote[] = []
  const addedNotes: CheckpointDiffNote[] = []
  const removedNotes: CheckpointDiffNote[] = []
  for (const entry of page) {
    if (entry.kind === 'modified') modifiedNotes.push(entry.item)
    else if (entry.kind === 'added') addedNotes.push(entry.item)
    else removedNotes.push(entry.item)
  }
  return {
    snapshotCounts: counts(snapshot),
    currentCounts: counts(current),
    addedNotes,
    removedNotes,
    modifiedNotes,
    totalChanged,
    addedCount: added.length,
    removedCount: removed.length,
    modifiedCount: modified.length,
    hasMore: offset + page.length < totalChanged,
  }
}
