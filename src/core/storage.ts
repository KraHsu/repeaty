import { studySettings, studySettingsSchema } from './study-settings'
import { isPristineStarterLibrary } from './starter/detect'
import { libraryFromSnapshot } from '../sync/projection'
import { fsrsModelSchema, studyEventSchema, studyActivitySchema } from './study-data'
import {
  sourceConnectionSchema,
  sourceCandidateSchema,
  materialCollectionSchema,
} from './collection-data'
import { msg, LocalizedError } from '../i18n'
import { retiredNoteSchema, type RetiredNote } from './retirement'
import {
  captureRetiredNote,
  retiredNoteIds,
  retiredSourceRisk,
  validateRetiredSources,
} from './retired-updates'
import { prepareRetiredDocument } from './retired-document'
import { parseOperationHistory, type OperationHistory } from './operation-history'
import { openDB, type DBSchema, type IDBPDatabase, type IDBPTransaction } from 'idb'
import {
  emptyLibrary,
  librarySchema,
  workspaceLibrarySchema,
  validateLibraryReferences,
  migrateLibrary,
  deckSchema,
  noteSchema,
  cardSchema,
  reviewSchema,
  mediaSchema,
  savedSearchSchema,
  type Library,
  type MediaUpload,
  type SearchFilter,
  type CardView,
  renderCard,
} from './model'
import { sourceSchema, type Source } from './source-data'
import { materialReceiptSchema, validateMaterialChanges } from './material-data'
import { automationReceiptSchema, validateAutomationReceipts } from './automation-data'
import { validateSourceOrigins } from './sources'
import { cardDraftSchema, MAX_DRAFTS, type CardDraft } from './card-draft-data'
import { checkSourceDraftVersion, sourceDraftSchema, type SourceDraft } from './source-workbench'
import { materialFolderSchema } from './material-organization-data'
import { compileSearch } from './search'
import { available } from './scheduler'
import {
  practiceSchema,
  attemptSchema,
  hasAttemptBody,
  summarizeAttempt,
  type Attempt,
} from './practice-data'
import type { SyncCommit } from '../sync/commit'
import {
  parseSyncClock,
  parseSyncEvents,
  sameSyncValue,
  type SyncChange,
  type SyncClock,
  type SyncEvent,
  type SyncSnapshot,
} from '../sync/protocol'
import { CHUNK_SIZE, decodeBase64, encodeBase64 } from '../browser/sync-crypto'
import { sha256Hex } from './hash'
import {
  buildLocalEvent,
  chunkCountForSize,
  diffRetiredNoteMaps,
  expectedChunkLength,
  isValidDeviceId,
  isValidUuid,
  objectStorageKey,
  parseObjectMeta,
  retiredNoteToSyncMap,
  validateAppliedClock,
  type SyncChunkRecord,
  type SyncDocumentRecord,
  type SyncMediaBlobRecord,
  type SyncObjectMeta,
  type SyncStateRecord,
  type SyncValueRecord,
} from '../browser/sync-journal'

import {
  DEFAULT_CHECKPOINT_POLICY,
  REASON_MANUAL,
  REASON_SCHEDULED,
  checkpointPolicySchema,
  checkpointPruneRulesSchema,
  classifyCheckpointReason,
  computeCheckpointDiff,
  computeEstimatedPinnedBytes,
  computeFreedHistoryBytes,
  normalizeCheckpointText,
  selectPruneCheckpointIds,
  selectRetainedCheckpointIds,
  utf8ByteLength,
  type BackupSummary,
  type CheckpointCreateInput,
  type CheckpointCreateResult,
  type CheckpointDeleteResult,
  type CheckpointDiffResult,
  type CheckpointExportPayload,
  type CheckpointKind,
  type CheckpointListResult,
  type CheckpointMetaRow,
  type CheckpointPolicy,
  type CheckpointPruneResult,
  type CheckpointPruneRules,
  type CheckpointUpdateInput,
  type RetiredPurgeResult,
  type StorageBreakdown,
} from './checkpoints'
export {
  DEFAULT_CHECKPOINT_POLICY,
  REASON_MANUAL,
  REASON_SCHEDULED,
  checkpointPolicySchema,
  checkpointPruneRulesSchema,
  type BackupSummary,
  type CheckpointCreateInput,
  type CheckpointCreateResult,
  type CheckpointDeleteResult,
  type CheckpointDiffResult,
  type CheckpointExportPayload,
  type CheckpointKind,
  type CheckpointListResult,
  type CheckpointPolicy,
  type CheckpointPruneResult,
  type CheckpointPruneRules,
  type CheckpointUpdateInput,
  type RetiredPurgeResult,
  type StorageBreakdown,
} from './checkpoints'

export interface Snapshot {
  revision: number
  library: Library
  operationHistory?: OperationHistory
}
export interface AutoBackup {
  id: string
  createdAt: string
  revision: number
  reason: string
  library: Library
}
export const recordStores = [
  'decks',
  'notes',
  'cards',
  'reviews',
  'media',
  'savedSearches',
  'practices',
  'attempts',
  'sources',
  'materialReceipts',
  'automationReceipts',
  'materialFolders',
  'materialCollections',
  'sourceConnections',
  'sourceCandidates',
  'studySettings',
  'studyEvents',
  'studyActivity',
  'fsrsModels',
] as const
export type RecordStore = (typeof recordStores)[number]
type Entity = Library[RecordStore][number]
interface Row {
  id: string
  value: Entity
  position: number
  deckId?: string
}
interface RecordTable {
  key: string
  value: Row
  indexes: { position: number; deckId: [string, number] }
}
interface Change {
  revision: number
  store: RecordStore
  id: string
  before?: Row
}
interface Metadata {
  revision: number
  counts: Record<RecordStore, number>
}
interface StoredCheckpoint {
  id: string
  createdAt: string
  revision: number
  reason: string
  cards: number
  notes: number
  sources?: number
  kind?: CheckpointKind
  label?: string | null
  note?: string | null
  pinned?: boolean
  legacy?: boolean
}
interface RepeatyDB extends DBSchema {
  workspace: { key: string; value: { revision: number; library: unknown } }
  assets: { key: string; value: Blob }
  backups: { key: string; value: AutoBackup }
  meta: { key: string; value: Metadata | CheckpointPolicy }
  checkpoints: { key: string; value: StoredCheckpoint }
  history: {
    key: [number, string, string]
    value: Change
    indexes: { revision: number; store: string }
  }
  decks: RecordTable
  notes: RecordTable
  cards: RecordTable
  reviews: RecordTable
  media: RecordTable
  savedSearches: RecordTable
  practices: RecordTable
  attempts: RecordTable
  attemptSummaries: RecordTable
  sources: RecordTable
  materialReceipts: RecordTable
  automationReceipts: RecordTable
  sourceConnections: RecordTable
  studySettings: RecordTable
  studyEvents: RecordTable
  studyActivity: RecordTable
  fsrsModels: RecordTable
  sourceCandidates: RecordTable
  materialFolders: RecordTable
  materialCollections: RecordTable
  cardDrafts: { key: string; value: CardDraft }
  sourceDrafts: { key: string; value: SourceDraft }
  operationHistory: { key: string; value: OperationHistory }
  retiredNotes: { key: string; value: RetiredNote }
  retiredMedia: { key: string; value: Library['media'][number] }
  retiredChanges: {
    key: [number, string]
    value: { revision: number; id: string; before?: RetiredNote }
    indexes: { revision: number }
  }
  retiredAssets: {
    key: string
    value: { revision: number; ids: string[] }
    indexes: { revision: number }
  }
  syncState: { key: string; value: SyncStateRecord }
  syncEvents: {
    key: string
    value: SyncEvent
    indexes: { deviceSeq: [string, number] }
  }
  syncArchives: { key: [string, string]; value: SyncEvent }
  syncValues: { key: [string, string]; value: SyncValueRecord }
  syncMediaBlobs: { key: string; value: SyncMediaBlobRecord }
  syncChunks: { key: [string, number]; value: SyncChunkRecord }
  syncDocuments: { key: string; value: SyncDocumentRecord }
  syncConfig: { key: string; value: unknown }
}
const stores = [
  'workspace',
  'assets',
  'backups',
  'meta',
  'checkpoints',
  'history',
  'attemptSummaries',
  'cardDrafts',
  'sourceDrafts',
  'operationHistory',
  'retiredNotes',
  'retiredMedia',
  'retiredChanges',
  'retiredAssets',
  'syncState',
  'syncEvents',
  'syncArchives',
  'syncValues',
  'syncMediaBlobs',
  'syncChunks',
  'syncDocuments',
  'syncConfig',
  ...recordStores,
] as const
type Transaction = IDBPTransaction<RepeatyDB, typeof stores, 'readwrite'>
interface DeviceSeqCursor {
  readonly key: [string, number]
  continue(): Promise<DeviceSeqCursor | null>
}
interface SyncStatusTx {
  objectStore(name: 'syncState'): { get(key: 'main'): Promise<SyncStateRecord | undefined> }
  objectStore(name: 'syncEvents'): {
    index(name: 'deviceSeq'): {
      openKeyCursor(): Promise<DeviceSeqCursor | null>
    }
  }
}
const SYNC_SPLIT_TARGET_BYTES = 4 * 1024 * 1024
const SYNC_LIST_BATCH_MAX_BYTES = 8 * 1024 * 1024
const SYNC_EVENT_MAX_BYTES = 10 * 1024 * 1024
const MAX_ASSET_HASH_CACHE = 4096
const textEncoder = new TextEncoder()

function validateSyncValueKey(namespace: string, id: string) {
  if (
    (namespace !== 'settings' && !/^plugin:[a-z][a-z0-9-]{0,63}$/.test(namespace)) ||
    typeof id !== 'string' ||
    !id.length ||
    id.length > 200 ||
    (namespace === 'settings' && !id.startsWith('plugin:'))
  ) {
    throw new Error('sync-invalid-data')
  }
}

function splitSyncChanges(
  changes: SyncChange[],
  maxBytes = SYNC_SPLIT_TARGET_BYTES,
): SyncChange[][] {
  const chunks: SyncChange[][] = []
  let current: SyncChange[] = []
  let bytes = 0
  for (const change of changes) {
    const size = textEncoder.encode(JSON.stringify(change)).byteLength
    if (size > SYNC_EVENT_MAX_BYTES) throw new Error('sync-event-limit')
    if (current.length && (bytes + size > maxBytes || current.length >= 10_000)) {
      chunks.push(current)
      current = []
      bytes = 0
    }
    bytes += size
    current.push(change)
  }
  if (current.length) chunks.push(current)
  return chunks
}

function buildBoundedLocalEvent(
  groupId: string,
  deviceId: string,
  currentClock: SyncClock,
  changes: SyncChange[],
) {
  const built = buildLocalEvent(groupId, deviceId, currentClock, changes)
  if (textEncoder.encode(JSON.stringify(built.event)).byteLength > SYNC_EVENT_MAX_BYTES) {
    throw new Error('sync-event-limit')
  }
  return built
}
const schemas = {
  sources: sourceSchema,
  materialReceipts: materialReceiptSchema,
  automationReceipts: automationReceiptSchema,
  sourceConnections: sourceConnectionSchema,
  sourceCandidates: sourceCandidateSchema,
  studySettings: studySettingsSchema,
  studyEvents: studyEventSchema,
  studyActivity: studyActivitySchema,
  fsrsModels: fsrsModelSchema,
  materialFolders: materialFolderSchema,
  materialCollections: materialCollectionSchema,
  decks: deckSchema,
  notes: noteSchema,
  cards: cardSchema,
  reviews: reviewSchema,
  media: mediaSchema,
  savedSearches: savedSearchSchema,
  practices: practiceSchema,
  attempts: attemptSchema,
}
export const MAX_AUTO_BACKUPS = DEFAULT_CHECKPOINT_POLICY.keepOperationCount
const counts = (library: Library) =>
  Object.fromEntries(recordStores.map((key) => [key, library[key].length])) as Metadata['counts']
const newest = (
  a: { createdAt: string; revision: number },
  b: { createdAt: string; revision: number },
) => b.revision - a.revision || b.createdAt.localeCompare(a.createdAt)
function normalizeCheckpointRow(entry: StoredCheckpoint): CheckpointMetaRow {
  const reason = entry.reason === '自动备份' ? REASON_SCHEDULED : entry.reason
  return {
    id: entry.id,
    createdAt: entry.createdAt,
    revision: entry.revision,
    reason,
    cards: entry.cards,
    notes: entry.notes,
    sources: entry.sources ?? 0,
    kind: entry.kind ?? classifyCheckpointReason(entry.reason),
    label: entry.label ?? null,
    note: entry.note ?? null,
    pinned: Boolean(entry.pinned),
    legacy: entry.legacy,
  }
}
function toBackupSummary(
  row: CheckpointMetaRow,
  allRows: readonly CheckpointMetaRow[],
  revBytes: ReadonlyMap<number, number>,
): BackupSummary {
  return {
    id: row.id,
    createdAt: row.createdAt,
    revision: row.revision,
    reason: row.reason,
    cards: row.cards,
    notes: row.notes,
    sources: row.sources,
    kind: row.kind,
    label: row.label,
    note: row.note,
    pinned: row.pinned,
    estimatedPinnedBytes: computeEstimatedPinnedBytes(row, allRows, revBytes),
  }
}
export interface CardPage {
  cards: CardView[]
  total: number
  eligible: number
  studyIds: string[]
}

/** Domain updates are immutable: keep unchanged records by reference. Only changed rows are written. */
export function createRepository(
  name = 'repeaty',
  onBlocked?: () => void,
  options: { compactHistory?: boolean } = {},
) {
  // save() shadows `options` with its own parameter, so keep the repository setting here.
  const compactHistory = Boolean(options.compactHistory)
  let database: Promise<IDBPDatabase<RepeatyDB>> | undefined
  function openDatabase(): Promise<IDBPDatabase<RepeatyDB>> {
    let upgradeError: unknown
    let hasUpgradeError = false
    const rawOpen = openDB<RepeatyDB>(name, 26, {
      async upgrade(db, _oldVersion, _newVersion, tx) {
        try {
          for (const store of stores)
            if (!db.objectStoreNames.contains(store)) db.createObjectStore(store)
          for (const store of recordStores) {
            const table = tx.objectStore(store)
            if (!table.indexNames.contains('position')) table.createIndex('position', 'position')
            if (!table.indexNames.contains('deckId'))
              table.createIndex('deckId', ['deckId', 'position'])
          }
          const history = tx.objectStore('history')
          for (const name of ['retiredChanges', 'retiredAssets'] as const) {
            const table = tx.objectStore(name)
            if (!table.indexNames.contains('revision')) table.createIndex('revision', 'revision')
          }
          if (!history.indexNames.contains('revision')) history.createIndex('revision', 'revision')
          if (!history.indexNames.contains('store')) history.createIndex('store', 'store')
          const syncEvents = tx.objectStore('syncEvents')
          if (!syncEvents.indexNames.contains('deviceSeq'))
            syncEvents.createIndex('deviceSeq', ['deviceId', 'sequence'])
          const summaries = tx.objectStore('attemptSummaries')
          if (!summaries.indexNames.contains('position'))
            summaries.createIndex('position', 'position')
          let cursor = _oldVersion < 16 ? await tx.objectStore('attempts').openCursor() : null
          while (cursor) {
            const row = cursor.value
            await summaries.put({ ...row, value: summarizeAttempt(row.value as Attempt) }, row.id)
            cursor = await cursor.continue()
          }
        } catch (error) {
          // An async upgrade callback must abort explicitly on JavaScript errors too.
          // Propagate the original error through the openDB promise rather than leaving
          // an unhandled rejection from idb's unawaited upgradeneeded listener.
          upgradeError = error
          hasUpgradeError = true
          await abort(tx)
        }
      },
      blocking() {
        if (database === pending) database = undefined
        void rawOpen.then((db) => db.close()).catch(() => {})
      },
      terminated() {
        if (database === pending) database = undefined
      },
      blocked() {
        onBlocked?.()
      },
    })
    const pending = rawOpen.catch((error) => {
      if (database === pending) database = undefined
      throw hasUpgradeError ? upgradeError : error
    })
    // Avoid unhandled rejection if open fails before a caller awaits getDatabase().
    pending.catch(() => {})
    database = pending
    return pending
  }
  function getDatabase() {
    return database ?? openDatabase()
  }
  openDatabase()
  let cached: Snapshot | undefined
  let maps = new Map<RecordStore, Map<string, { value: Entity; position: number }>>()
  const assetHashCache = new Map<string, { size: number; mime: string; hash: string }>()
  function cacheAssetHash(id: string, entry: { size: number; mime: string; hash: string }) {
    assetHashCache.delete(id)
    assetHashCache.set(id, entry)
    while (assetHashCache.size > MAX_ASSET_HASH_CACHE) {
      const oldest = assetHashCache.keys().next().value
      if (oldest === undefined) break
      assetHashCache.delete(oldest)
    }
  }
  async function hashAssetBlob(id: string, blob: Blob): Promise<string> {
    const cachedHash = assetHashCache.get(id)
    if (cachedHash && cachedHash.size === blob.size && cachedHash.mime === blob.type) {
      assetHashCache.delete(id)
      assetHashCache.set(id, cachedHash)
      return cachedHash.hash
    }
    const bytes = new Uint8Array(await blob.arrayBuffer())
    const hash = await sha256Hex(bytes)
    cacheAssetHash(id, { size: blob.size, mime: blob.type, hash })
    return hash
  }
  function toSyncJson(value: unknown): unknown {
    return value === null || value === undefined ? null : JSON.parse(JSON.stringify(value))
  }
  async function buildSyncSnapshotInTx(tx: Transaction): Promise<SyncSnapshot> {
    const snapshot: SyncSnapshot = { records: {}, values: {}, retired: {} }
    for (const store of recordStores) {
      const rows = await tx.objectStore(store).index('position').getAll()
      const table: Record<string, { position: number; value: unknown }> = Object.create(null)
      for (const row of rows) {
        table[row.id] = { position: row.position, value: toSyncJson(row.value) }
      }
      snapshot.records[store] = table
    }
    const values = await tx.objectStore('syncValues').getAll()
    for (const entry of values) {
      ;(snapshot.values[entry.namespace] ??= Object.create(null))[entry.id] = {
        position: 0,
        value: toSyncJson(entry.value),
      }
    }
    const retiredNotes = await tx.objectStore('retiredNotes').getAll()
    for (const note of retiredNotes) {
      for (const entry of retiredNoteToSyncMap(note).values()) {
        const subStore = entry.store.slice('retired:'.length)
        ;(snapshot.retired[subStore] ??= Object.create(null))[entry.id] = entry.row
      }
    }
    const standaloneRetiredMedia = await tx.objectStore('retiredMedia').getAll()
    for (const meta of standaloneRetiredMedia) {
      const mediaTable = (snapshot.retired.media ??= Object.create(null))
      if (!Object.hasOwn(mediaTable, meta.id)) {
        mediaTable[meta.id] = { position: 0, value: toSyncJson(meta) }
      }
    }
    return snapshot
  }
  async function scanSyncEventsClockInTx(
    tx: SyncStatusTx,
    appliedClock?: SyncClock,
  ): Promise<{ pending: number; receivedClock: SyncClock }> {
    const receivedClock: SyncClock = Object.create(null)
    let pending = 0
    let cursor = await tx.objectStore('syncEvents').index('deviceSeq').openKeyCursor()
    while (cursor) {
      const [deviceId, sequence] = cursor.key
      if (appliedClock && sequence > (appliedClock[deviceId] ?? 0)) pending++
      const prev = receivedClock[deviceId] ?? 0
      if (sequence === prev + 1) receivedClock[deviceId] = sequence
      cursor = await cursor.continue()
    }
    return { pending, receivedClock }
  }
  async function readSyncStatusInTx(tx: SyncStatusTx) {
    const state = await tx.objectStore('syncState').get('main')
    if (!state) {
      return {
        groupId: null as string | null,
        clock: {} as SyncClock,
        pending: 0,
        receivedClock: {} as SyncClock,
      }
    }
    const { pending, receivedClock } = await scanSyncEventsClockInTx(tx, state.clock)
    return {
      groupId: state.groupId,
      clock: { ...state.clock },
      pending,
      receivedClock,
    }
  }
  function remember(
    snapshot: Snapshot,
    patches?: { store: RecordStore; id: string; row?: Row; positionOnly?: number }[],
  ) {
    if (options.compactHistory && snapshot.library.attempts.some(hasAttemptBody)) {
      snapshot = {
        ...snapshot,
        library: {
          ...snapshot.library,
          attempts: snapshot.library.attempts.map((entry) =>
            hasAttemptBody(entry) ? summarizeAttempt(entry) : entry,
          ),
        },
      }
    }
    cached = snapshot
    if (patches) {
      for (const patch of patches) {
        if (patch.positionOnly !== undefined) {
          const current = maps.get(patch.store)!.get(patch.id)
          if (current)
            maps.get(patch.store)!.set(patch.id, { ...current, position: patch.positionOnly })
        } else if (patch.row)
          maps.get(patch.store)!.set(patch.id, {
            value:
              options.compactHistory && patch.store === 'attempts'
                ? snapshot.library.attempts[patch.row.position]!
                : patch.row.value,
            position: patch.row.position,
          })
        else maps.get(patch.store)!.delete(patch.id)
      }
      return snapshot
    }
    maps = new Map(
      recordStores.map((store) => [
        store,
        new Map(snapshot.library[store].map((value, position) => [value.id, { value, position }])),
      ]),
    )
    return snapshot
  }
  async function abort(tx: { abort(): void; done: Promise<unknown> }) {
    try {
      tx.abort()
    } catch {
      /* Already aborted. */
    }
    await tx.done.catch(() => {})
  }
  async function readLibrary(tx: Transaction): Promise<Library> {
    const library = emptyLibrary()
    await Promise.all(
      recordStores.map(async (store) => {
        const source = store === 'attempts' && options.compactHistory ? 'attemptSummaries' : store
        const rows = await tx.objectStore(source).index('position').getAll()
        ;(library[store] as Entity[]) = rows.map((row) => row.value)
      }),
    )
    return library
  }
  const changed = () => new LocalizedError(msg('数据已在另一个标签页更新，请刷新页面后重试。'))
  async function readPolicyInTx(tx: {
    objectStore(name: 'meta'): {
      get(key: string): Promise<Metadata | CheckpointPolicy | undefined>
    }
  }): Promise<CheckpointPolicy> {
    const raw = await tx.objectStore('meta').get('checkpointPolicy')
    const parsed = checkpointPolicySchema.safeParse(raw)
    return parsed.success ? parsed.data : { ...DEFAULT_CHECKPOINT_POLICY }
  }
  async function historyBytesByRevisionInTx(tx: {
    objectStore(name: 'history'): { getAll(): Promise<Change[]> }
    objectStore(name: 'retiredChanges'): {
      getAll(): Promise<{ revision: number; id: string; before?: RetiredNote }[]>
    }
  }): Promise<Map<number, number>> {
    const map = new Map<number, number>()
    const [changes, retiredChanges] = await Promise.all([
      tx.objectStore('history').getAll(),
      tx.objectStore('retiredChanges').getAll(),
    ])
    for (const change of changes) {
      const size =
        utf8ByteLength(change.store) +
        utf8ByteLength(change.id) +
        (change.before ? utf8ByteLength(change.before) : 0)
      map.set(change.revision, (map.get(change.revision) ?? 0) + size)
    }
    for (const change of retiredChanges) {
      const size = utf8ByteLength(change.id) + (change.before ? utf8ByteLength(change.before) : 0)
      map.set(change.revision, (map.get(change.revision) ?? 0) + size)
    }
    return map
  }
  async function truncateUnreachableHistory(tx: Transaction, remaining: CheckpointMetaRow[]) {
    const revisions = remaining.filter((entry) => !entry.legacy).map((entry) => entry.revision)
    const oldest = revisions.length ? Math.min(...revisions) : Infinity
    let cursor = await tx
      .objectStore('history')
      .index('revision')
      .openCursor(IDBKeyRange.upperBound(oldest))
    while (cursor) {
      await cursor.delete()
      cursor = await cursor.continue()
    }
    // Key-only pruning never loads retired attempt bodies during an ordinary checkpoint.
    for (const name of oldest >= 1 ? (['retiredChanges', 'retiredAssets'] as const) : []) {
      let retired = await tx
        .objectStore(name)
        .index('revision')
        .openKeyCursor(IDBKeyRange.bound(1, oldest))
      while (retired) {
        await tx.objectStore(name).delete(retired.primaryKey as never)
        retired = await retired.continue()
      }
    }
  }
  async function prune(tx: Transaction, now = new Date()) {
    const policy = await readPolicyInTx(tx)
    const checkpoints = (await tx.objectStore('checkpoints').getAll())
      .map(normalizeCheckpointRow)
      .sort(newest)
    const keep = selectRetainedCheckpointIds(checkpoints, policy, now)
    const expired = checkpoints.filter((entry) => !keep.has(entry.id))
    for (const entry of expired) {
      await tx.objectStore('checkpoints').delete(entry.id)
      if (entry.legacy) await tx.objectStore('backups').delete(entry.id)
    }
    const remaining = checkpoints.filter((entry) => keep.has(entry.id))
    await truncateUnreachableHistory(tx, remaining)
    return expired.length > 0
  }
  async function checkpoint(
    tx: Transaction,
    meta: Metadata,
    reason: string,
    now: Date,
    force: boolean,
  ) {
    const policy = await readPolicyInTx(tx)
    if (!force) {
      if (!meta.counts.notes && !meta.counts.sources) return false
      if (policy.scheduledIntervalMinutes === 0) return false
    }
    const entries = (await tx.objectStore('checkpoints').getAll()).map(normalizeCheckpointRow)
    const latest = [...entries].sort(newest)[0]
    if (
      entries.some((entry) => entry.revision === meta.revision && !entry.legacy) ||
      (!force &&
        latest &&
        now.getTime() - new Date(latest.createdAt).getTime() <
          policy.scheduledIntervalMinutes * 60_000)
    )
      return false
    const entry: StoredCheckpoint = {
      id: crypto.randomUUID(),
      createdAt: now.toISOString(),
      revision: meta.revision,
      reason: reason === '自动备份' ? REASON_SCHEDULED : reason,
      cards: meta.counts.cards,
      notes: meta.counts.notes,
      sources: meta.counts.sources,
      kind: classifyCheckpointReason(reason, force),
      label: null,
      note: null,
      pinned: false,
    }
    await tx.objectStore('checkpoints').put(entry, entry.id)
    return prune(tx, now)
  }
  async function collectUnusedAssets(tx: Transaction): Promise<string[]> {
    const used = new Set(await tx.objectStore('media').getAllKeys())
    for (const entry of await tx.objectStore('retiredAssets').getAll())
      for (const id of entry.ids) used.add(id)
    for (const id of await tx.objectStore('retiredMedia').getAllKeys()) used.add(id)
    for (const id of (await tx.objectStore('operationHistory').get('main'))?.mediaIds ?? [])
      used.add(id)
    for (const draft of await tx.objectStore('sourceDrafts').getAll()) used.add(draft.mediaId)
    // Only media changes and legacy snapshots can retain deleted blobs, not the entire study history.
    for (const change of await tx.objectStore('history').index('store').getAll('media'))
      if (change.before) used.add(change.id)
    for (const entry of await tx.objectStore('backups').getAll())
      for (const media of migrateLibrary(entry.library).media) used.add(media.id)
    const deleted: string[] = []
    for (const id of await tx.objectStore('assets').getAllKeys())
      if (!used.has(id)) {
        await tx.objectStore('assets').delete(id)
        deleted.push(id)
      }
    return deleted
  }
  async function migrate(tx: Transaction): Promise<Metadata> {
    const meta = (await tx.objectStore('meta').get('main')) as Metadata | undefined
    if (meta) {
      meta.counts.sources ??= 0
      meta.counts.practices ??= 0
      meta.counts.attempts ??= 0
      meta.counts.materialReceipts ??= 0
      meta.counts.automationReceipts ??= 0
      meta.counts.materialFolders ??= 0
      meta.counts.materialCollections ??= 0
      meta.counts.sourceConnections ??= 0
      meta.counts.sourceCandidates ??= 0
      meta.counts.studySettings ??= 0
      meta.counts.studyEvents ??= 0
      meta.counts.studyActivity ??= 0
      meta.counts.fsrsModels ??= 0
      return meta
    }
    const old = await tx.objectStore('workspace').get('main')
    const library = old ? migrateLibrary(old.library) : emptyLibrary()
    const next = { revision: old ? old.revision + 1 : 0, counts: counts(library) }
    const noteDecks = new Map(library.notes.map((note) => [note.id, note.deckId]))
    for (const store of recordStores) {
      await Promise.all(
        library[store].map((value, position) =>
          tx.objectStore(store).put(
            {
              id: value.id,
              value,
              position,
              deckId:
                store === 'cards'
                  ? noteDecks.get((value as Library['cards'][number]).noteId)
                  : undefined,
            },
            value.id,
          ),
        ),
      )
      if (store === 'attempts')
        await Promise.all(
          library.attempts.map((value, position) =>
            tx
              .objectStore('attemptSummaries')
              .put({ id: value.id, value: summarizeAttempt(value), position }, value.id),
          ),
        )
    }
    for (const entry of await tx.objectStore('backups').getAll()) {
      const normalized = migrateLibrary(entry.library)
      await tx.objectStore('checkpoints').put(
        {
          id: entry.id,
          createdAt: entry.createdAt,
          revision: entry.revision,
          reason: entry.reason === '自动备份' ? REASON_SCHEDULED : entry.reason,
          cards: normalized.cards.length,
          notes: normalized.notes.length,
          sources: normalized.sources.length,
          kind: classifyCheckpointReason(entry.reason),
          label: null,
          note: null,
          pinned: false,
          legacy: true,
        },
        entry.id,
      )
    }
    await tx.objectStore('meta').put(next, 'main')
    if (old) {
      await checkpoint(tx, next, '升级前快照', new Date(), true)
      await tx.objectStore('workspace').delete('main')
    }
    return next
  }
  return {
    async retiredNote(id: string): Promise<RetiredNote> {
      const tx = (await getDatabase()).transaction(['meta', 'retiredNotes'], 'readonly')
      const [meta, value] = await Promise.all([
        tx.objectStore('meta').get('main') as Promise<Metadata | undefined>,
        tx.objectStore('retiredNotes').get(id),
      ])
      await tx.done
      if (cached && cached.revision !== meta?.revision) throw changed()
      return retiredNoteSchema.parse({
        ...(value ?? {
          note: null,
          document: null,
          cards: [],
          reviews: [],
          practices: [],
          attempts: [],
          media: [],
        }),
        revision: meta?.revision ?? 0,
      })
    },
    async retiredNotes(checkpointId?: string): Promise<RetiredNote[]> {
      const tx = (await getDatabase()).transaction(
        ['meta', 'retiredNotes', 'retiredChanges', 'checkpoints'],
        'readonly',
      )
      const meta = (await tx.objectStore('meta').get('main')) as Metadata | undefined
      if (cached && cached.revision !== meta?.revision) {
        await tx.done
        throw changed()
      }
      const table = new Map(
        (await tx.objectStore('retiredNotes').getAll()).map((value) => [
          value.note?.id ?? value.cards[0]!.noteId,
          value,
        ]),
      )
      let revision = meta?.revision ?? 0
      if (checkpointId) {
        const checkpoint = await tx.objectStore('checkpoints').get(checkpointId)
        if (!checkpoint) {
          await tx.done
          throw changed()
        }
        revision = checkpoint.revision
        let cursor = await tx
          .objectStore('retiredChanges')
          .index('revision')
          .openCursor(IDBKeyRange.lowerBound(revision, true), 'prev')
        while (cursor) {
          if (cursor.value.before) table.set(cursor.value.id, cursor.value.before)
          else table.delete(cursor.value.id)
          cursor = await cursor.continue()
        }
      }
      await tx.done
      return [...table.values()].map((value) => retiredNoteSchema.parse({ ...value, revision }))
    },
    async readSourceDraft(sourceId: string) {
      const draft = await (await getDatabase()).get('sourceDrafts', sourceId)
      return draft ? sourceDraftSchema.parse(draft) : undefined
    },
    async writeSourceDraft(input: SourceDraft) {
      const draft = sourceDraftSchema.parse(input)
      if (draft.scope !== `local:${name}`) throw changed()
      const tx = (await getDatabase()).transaction(['sourceDrafts', 'sources'], 'readwrite')
      try {
        checkSourceDraftVersion(
          (await tx.objectStore('sources').get(draft.sourceId))?.value as
            Library['sources'][number] | undefined,
          draft,
        )
        const store = tx.objectStore('sourceDrafts')
        if (!(await store.get(draft.sourceId)) && (await store.count()) >= 50)
          throw new Error('材料草稿已达到 50 份上限。')
        await store.put(draft, draft.sourceId)
        await tx.done
      } catch (error) {
        await abort(tx)
        throw error
      }
    },
    async discardSourceDraft(sourceId: string, id: string) {
      const tx = (await getDatabase()).transaction('sourceDrafts', 'readwrite')
      if ((await tx.store.get(sourceId))?.id === id) await tx.store.delete(sourceId)
      await tx.done
    },
    scope: () => `local:${name}`,
    async readCardDrafts() {
      const tx = (await getDatabase()).transaction('cardDrafts', 'readonly')
      const [rows, keys] = await Promise.all([tx.store.getAll(), tx.store.getAllKeys()])
      await tx.done
      if (rows.length > MAX_DRAFTS) throw changed()
      return rows
        .map((raw, index) => {
          const draft = cardDraftSchema.parse(raw)
          if (draft.scope !== `local:${name}` || draft.id !== keys[index]) throw changed()
          return draft
        })
        .sort(
          (a, b) =>
            a.position - b.position ||
            a.receivedAt.localeCompare(b.receivedAt) ||
            a.id.localeCompare(b.id),
        )
    },
    async addCardDrafts(entries: CardDraft[]) {
      const drafts = entries.map((draft) => cardDraftSchema.parse(draft))
      if (drafts.some((draft) => draft.scope !== `local:${name}`)) throw changed()
      const tx = (await getDatabase()).transaction('cardDrafts', 'readwrite')
      try {
        const existing = new Set(await tx.store.getAllKeys())
        const added = drafts.filter((draft) => !existing.has(draft.id))
        if (existing.size + added.length > MAX_DRAFTS)
          throw new LocalizedError(msg('待确认草稿已达 50 条，请先保存或丢弃一些草稿。'))
        // Retried batches must never overwrite edits already saved by the user.
        for (const draft of added) await tx.store.add(draft, draft.id)
        await tx.done
      } catch (error) {
        await abort(tx)
        throw error
      }
    },
    async updateCardDraft(entry: CardDraft) {
      const draft = cardDraftSchema.parse(entry)
      if (draft.scope !== `local:${name}`) throw changed()
      const tx = (await getDatabase()).transaction('cardDrafts', 'readwrite')
      try {
        if (!(await tx.store.get(draft.id))) throw changed()
        await tx.store.put(draft, draft.id)
        await tx.done
      } catch (error) {
        await abort(tx)
        throw error
      }
    },
    async discardCardDraft(id: string) {
      await (await getDatabase()).delete('cardDrafts', id)
    },
    async load(): Promise<Snapshot> {
      const db = await getDatabase()
      const tx = db.transaction(stores, 'readwrite')
      try {
        const meta = await migrate(tx)
        const library = await readLibrary(tx)
        const history = await tx.objectStore('operationHistory').get('main')
        const operationHistory = history === undefined ? undefined : parseOperationHistory(history)
        await checkpoint(tx, meta, REASON_SCHEDULED, new Date(), false)
        await tx.done
        return remember({ revision: meta.revision, library, operationHistory })
      } catch (error) {
        await abort(tx)
        throw error
      }
    },
    async save(
      library: Library,
      expectedRevision: number,
      options: {
        assets?: MediaUpload[]
        reason?: string
        now?: Date
        consumeCardDraft?: string
        consumeSourceDraft?: string
        operationHistory?: OperationHistory
        retired?: RetiredNote[]
        sync?: SyncCommit
        skipCheckpoint?: boolean
      } = {},
    ): Promise<Snapshot> {
      if (!cached) await this.load()
      const operationHistory =
        options.operationHistory === undefined
          ? cached!.operationHistory
          : parseOperationHistory(options.operationHistory)
      const previous = cached!.library
      validateMaterialChanges(previous, library)
      if (previous.automationReceipts !== library.automationReceipts)
        validateAutomationReceipts(
          previous.automationReceipts,
          library.automationReceipts,
          (message) => {
            throw new Error(message)
          },
        )
      // The frequent grading path validates only changed cards/reviews. Structural edits and
      // external restores still receive complete cross-reference validation at the boundary.
      const progressOnly =
        [
          'decks',
          'notes',
          'media',
          'savedSearches',
          'sources',
          'materialReceipts',
          'automationReceipts',
          'materialFolders',
          'materialCollections',
          'sourceConnections',
          'sourceCandidates',
          'studySettings',
          'fsrsModels',
        ].every((key) => previous[key as RecordStore] === library[key as RecordStore]) &&
        library.cards.length === previous.cards.length &&
        library.cards.every((card) => {
          const prior = maps.get('cards')!.get(card.id)?.value as
            Library['cards'][number] | undefined
          return prior && prior.noteId === card.noteId && prior.variant === card.variant
        })
      if (!progressOnly || library.practices.length > 100_000 || library.attempts.length > 500_000)
        workspaceLibrarySchema.parse(library)
      if (library.reviews.length > 500_000)
        throw new LocalizedError(msg('复习记录已达到 50 万条上限，请先导出备份。'))
      if (library.studyEvents.length > 500_000 || library.studyActivity.length > 500_000)
        throw new Error('study-record-limit')
      const patches: { store: RecordStore; id: string; row?: Row; positionOnly?: number }[] = []
      const next = { ...library }
      const noteDecks = new Map(library.notes.map((note) => [note.id, note.deckId]))
      for (const store of recordStores) {
        if (
          previous[store] === library[store] &&
          !(store === 'cards' && previous.notes !== library.notes)
        )
          continue
        const before = maps.get(store)!
        // The normal grading operation appends reviews. Verify the immutable
        // prefix once, then validate/diff only the appended rows. Imported or
        // edited history still takes the complete validation path below.
        const append =
          store === 'reviews' &&
          progressOnly &&
          library.reviews.length > previous.reviews.length &&
          previous.reviews.every((review, index) => review === library.reviews[index])
        const seen = new Set<string>()
        const values: Entity[] = append ? [...previous.reviews] : []
        for (let position = values.length; position < library[store].length; position++) {
          const value = library[store][position]!
          if (seen.has(value.id) || (append && before.has(value.id)))
            throw new Error(`${store}: duplicate ID`)
          seen.add(value.id)
          const prior = before.get(value.id)
          const same =
            prior &&
            (prior.value === value || JSON.stringify(prior.value) === JSON.stringify(value))
          const normalized = same ? prior.value : schemas[store].parse(value)
          if (
            store === 'reviews' &&
            !same &&
            !maps.get('cards')!.has((normalized as Library['reviews'][number]).cardId) &&
            progressOnly
          )
            throw new Error('Review references a missing card')
          if (store === 'reviews' && progressOnly && !same) {
            const review = normalized as Library['reviews'][number]
            if (
              review.practiceId &&
              !library.practices.some(
                (entry) => entry.id === review.practiceId && entry.cardId === review.cardId,
              )
            )
              throw new Error('Review references a missing practice')
          }
          values.push(normalized)
          const deckId =
            store === 'cards'
              ? noteDecks.get((value as Library['cards'][number]).noteId)
              : undefined
          const oldNote =
            store === 'cards'
              ? (maps.get('notes')!.get((value as Library['cards'][number]).noteId)?.value as
                  Library['notes'][number] | undefined)
              : undefined
          // Compressed history keeps only summaries in memory. A record whose content is
          // unchanged but whose array index moved (an earlier record was deleted) must not
          // be rewritten: the cache holds a summary, so writing the row would replace the
          // stored body with it. Persist the new position alone.
          const positionOnly =
            store === 'attempts' &&
            compactHistory &&
            prior !== undefined &&
            same &&
            prior.position !== position
          if (positionOnly) {
            patches.push({ store, id: value.id, positionOnly: position })
          } else if (
            !same ||
            prior.position !== position ||
            (store === 'cards' && oldNote?.deckId !== deckId)
          )
            patches.push({
              store,
              id: value.id,
              row: { id: value.id, value: normalized, position, deckId },
            })
        }
        if (!append) for (const id of before.keys()) if (!seen.has(id)) patches.push({ store, id })
        ;(next[store] as Entity[]) = values
      }
      const hasHistory =
        previous.practices.length > 0 ||
        next.practices.length > 0 ||
        previous.attempts.length > 0 ||
        next.attempts.length > 0
      if (
        !progressOnly ||
        (hasHistory &&
          (previous.practices !== next.practices ||
            previous.attempts !== next.attempts ||
            previous.reviews !== next.reviews))
      )
        validateLibraryReferences(next, (message) => {
          throw new Error(message)
        })
      const contentChanged = new Set(
        patches
          .filter((patch) => {
            if (patch.store !== 'sources' || !patch.row) return false
            const previous = maps.get('sources')!.get(patch.id)?.value as Source | undefined
            const source = patch.row.value as Source
            return (
              !previous ||
              previous.mediaId !== source.mediaId ||
              previous.format !== source.format ||
              previous.characters !== source.characters ||
              previous.kind !== source.kind ||
              JSON.stringify(previous.origin) !== JSON.stringify(source.origin)
            )
          })
          .map((patch) => patch.id),
      )
      if (contentChanged.size) {
        const assets = new Map((options.assets ?? []).map((asset) => [asset.meta.id, asset.blob]))
        await validateSourceOrigins(
          next,
          contentChanged,
          async (id) => assets.get(id) ?? (await getDatabase()).get('assets', id),
        )
      }
      const db = await getDatabase()
      const retiredIds =
        options.retired === undefined && !progressOnly
          ? retiredNoteIds(previous, next)
          : new Set<string>()
      const retiredDocuments = new Map<string, RetiredNote['document']>()
      // Hashing and Blob reads must finish before opening the IndexedDB write transaction.
      // The revision guard inside that transaction still rejects a concurrent writer.
      for (const id of retiredIds) {
        const prior = await db.get('retiredNotes', id),
          note = previous.notes.find((entry) => entry.id === id)
        if (prior?.document && note)
          retiredDocuments.set(
            id,
            await prepareRetiredDocument(note, prior.document, (mediaId) =>
              db.get('assets', mediaId),
            ),
          )
      }
      const tx = db.transaction(stores, 'readwrite')
      try {
        const current = await migrate(tx)
        if (current.revision !== expectedRevision || cached!.revision !== expectedRevision)
          throw changed()
        if (options.consumeCardDraft) {
          if (!(await tx.objectStore('cardDrafts').get(options.consumeCardDraft))) throw changed()
          await tx.objectStore('cardDrafts').delete(options.consumeCardDraft)
        }
        if (options.consumeSourceDraft) {
          const draft = (await tx.objectStore('sourceDrafts').getAll()).find(
            (item) => item.id === options.consumeSourceDraft,
          )
          if (!draft) throw changed()
          await tx.objectStore('sourceDrafts').delete(draft.sourceId)
        }
        const expired =
          current.revision > 0 &&
          !options.skipCheckpoint &&
          (await checkpoint(
            tx,
            current,
            options.reason ?? REASON_SCHEDULED,
            options.now ?? new Date(),
            Boolean(options.reason),
          ))
        const revision = expectedRevision + 1
        const retain = (await tx.objectStore('checkpoints').getAll()).some((entry) => !entry.legacy)
        const activeSync = await tx.objectStore('syncState').get('main')
        const syncApply = options.sync
        if (syncApply && !activeSync) throw new Error('sync-not-enabled')
        let appliedNextClock: SyncClock | undefined
        if (syncApply && activeSync) {
          const appliedEvents: SyncEvent[] = []
          for (const eventId of syncApply.appliedIds) {
            const found = await tx.objectStore('syncEvents').get(eventId)
            if (!found) throw new Error('sync-preview-stale')
            appliedEvents.push(found)
          }
          appliedNextClock = validateAppliedClock(
            activeSync.clock,
            syncApply.expectedClock,
            appliedEvents,
            syncApply.clock,
          )
        }
        const captureLocalSync = Boolean(activeSync && !syncApply)
        const syncChangeMap = new Map<string, { change: SyncChange; beforePosition?: number }>()
        const recordSyncChange = (change: SyncChange, beforePosition?: number) => {
          const key = `${change.store}\0${change.id}`
          const existing = syncChangeMap.get(key)
          if (existing) {
            const mergedBefore = existing.change.before
            if (mergedBefore === null && change.after === null) {
              syncChangeMap.delete(key)
            } else if (
              mergedBefore !== null &&
              change.after !== null &&
              sameSyncValue(mergedBefore, change.after) &&
              (existing.beforePosition === undefined || existing.beforePosition === change.position)
            ) {
              syncChangeMap.delete(key)
            } else {
              syncChangeMap.set(key, {
                change: {
                  store: change.store,
                  id: change.id,
                  before: mergedBefore,
                  after: change.after,
                  ...(change.after !== null ? { position: change.position } : {}),
                },
                beforePosition: existing.beforePosition,
              })
            }
          } else if (change.before !== null || change.after !== null) {
            syncChangeMap.set(key, { change, beforePosition })
          }
        }
        async function readAggregateRetiredMedia() {
          const aggregate = new Map<string, Library['media'][number]>()
          for (const entry of await tx.objectStore('retiredNotes').getAll())
            for (const meta of entry.media) aggregate.set(meta.id, meta)
          for (const meta of await tx.objectStore('retiredMedia').getAll())
            if (!aggregate.has(meta.id)) aggregate.set(meta.id, meta)
          return aggregate
        }
        const beforeRetiredMedia =
          captureLocalSync && (options.retired !== undefined || retiredIds.size > 0)
            ? await readAggregateRetiredMedia()
            : undefined
        async function writeRetired(id: string, value: RetiredNote | undefined) {
          const table = tx.objectStore('retiredNotes'),
            before = await table.get(id)
          if (!before && !value) return
          if (captureLocalSync) {
            for (const change of diffRetiredNoteMaps(
              retiredNoteToSyncMap(before),
              retiredNoteToSyncMap(value),
            )) {
              // Diff retired:media across the aggregate union of all retired notes below.
              if (change.store === 'retired:media') continue
              recordSyncChange(change)
            }
          }
          if (retain) {
            await tx.objectStore('retiredChanges').put({ revision, id, before }, [revision, id])
            await tx
              .objectStore('retiredAssets')
              .put(
                { revision, ids: before?.media.map((meta) => meta.id) ?? [] },
                `${revision}:${id}`,
              )
          }
          if (value) {
            await table.put(retiredNoteSchema.parse({ ...value, revision }), id)
            await tx
              .objectStore('retiredAssets')
              .put({ revision: 0, ids: value.media.map((meta) => meta.id) }, `current:${id}`)
            if (value.document?.raw !== undefined) {
              const encoded = textEncoder.encode(value.document.raw)
              await tx
                .objectStore('syncDocuments')
                .put(
                  { hash: value.document.hash, size: encoded.byteLength, data: encoded },
                  value.document.hash,
                )
            }
          } else {
            await table.delete(id)
            await tx.objectStore('retiredAssets').delete(`current:${id}`)
          }
        }
        if (options.retired !== undefined) {
          const incoming = new Map<string, RetiredNote>()
          for (const raw of options.retired) {
            const value = retiredNoteSchema.parse(raw),
              id = value.note?.id ?? value.cards[0]?.noteId
            if (!id || incoming.has(id)) throw changed()
            value.attempts = value.attempts.map((attempt) => attemptSchema.parse(attempt))
            incoming.set(id, value)
          }
          for (const id of new Set([
            ...(await tx.objectStore('retiredNotes').getAllKeys()),
            ...incoming.keys(),
          ]))
            await writeRetired(id, incoming.get(id))
        } else if (!progressOnly) {
          for (const id of retiredIds) {
            const prior = await tx.objectStore('retiredNotes').get(id)
            const value = await captureRetiredNote(
              previous,
              next,
              id,
              prior,
              revision,
              async (attemptId) => {
                const body = await tx.objectStore('attempts').get(attemptId)
                if (!body) throw changed()
                return attemptSchema.parse(body.value)
              },
              retiredDocuments.get(id),
            )
            await writeRetired(id, value)
          }
        }
        if (captureLocalSync && beforeRetiredMedia) {
          const afterRetiredMedia = await readAggregateRetiredMedia()
          const keys = new Set([...beforeRetiredMedia.keys(), ...afterRetiredMedia.keys()])
          for (const id of [...keys].sort()) {
            const prevMeta = beforeRetiredMedia.get(id)
            const nextMeta = afterRetiredMedia.get(id)
            if (prevMeta && nextMeta) {
              const prevJson = toSyncJson(prevMeta)
              const nextJson = toSyncJson(nextMeta)
              if (!sameSyncValue(prevJson, nextJson)) {
                recordSyncChange(
                  {
                    store: 'retired:media',
                    id,
                    before: prevJson,
                    after: nextJson,
                    position: 0,
                  },
                  0,
                )
              }
            } else if (nextMeta) {
              recordSyncChange({
                store: 'retired:media',
                id,
                before: null,
                after: toSyncJson(nextMeta),
                position: 0,
              })
            } else if (prevMeta) {
              recordSyncChange(
                {
                  store: 'retired:media',
                  id,
                  before: toSyncJson(prevMeta),
                  after: null,
                },
                0,
              )
            }
          }
        }
        if (options.retired === undefined && retiredSourceRisk(previous, next))
          validateRetiredSources(previous, next, await tx.objectStore('retiredNotes').getAll())
        const retiredMedia = new Map<string, Library['media'][number]>()
        for (const entry of options.retired ?? [])
          for (const meta of entry.media) retiredMedia.set(meta.id, meta)
        const standaloneRetiredMedia = new Map<string, Library['media'][number]>()
        const promotedHashes: { id: string; size: number; mime: string; hash: string }[] = []
        if (syncApply) {
          const neededMedia = new Map<string, Library['media'][number]>()
          for (const meta of next.media) neededMedia.set(meta.id, meta)
          for (const meta of retiredMedia.values()) neededMedia.set(meta.id, meta)
          for (const [id, rawMeta] of Object.entries(syncApply.retiredMedia ?? {})) {
            const parsed = mediaSchema.parse(rawMeta)
            if (parsed.id !== id) throw new Error('sync-invalid-data')
            neededMedia.set(id, parsed)
            if (!retiredMedia.has(id)) standaloneRetiredMedia.set(id, parsed)
          }
          for (const meta of neededMedia.values()) {
            const staged = await tx.objectStore('syncMediaBlobs').get(meta.id)
            if (await tx.objectStore('assets').getKey(meta.id)) {
              if (staged && staged.mime === meta.type && staged.size === meta.size) {
                await tx.objectStore('syncMediaBlobs').delete(meta.id)
              }
              continue
            }
            if (staged && staged.mime === meta.type && staged.size === meta.size) {
              await tx.objectStore('assets').put(staged.blob, meta.id)
              await tx.objectStore('syncMediaBlobs').delete(meta.id)
              promotedHashes.push({
                id: meta.id,
                size: staged.size,
                mime: staged.mime,
                hash: staged.hash,
              })
            }
          }
          const retiredMediaStore = tx.objectStore('retiredMedia')
          await retiredMediaStore.clear()
          for (const meta of standaloneRetiredMedia.values()) {
            await retiredMediaStore.put(meta, meta.id)
          }
        }
        for (const asset of options.assets ?? []) {
          const meta =
            next.media.find((entry) => entry.id === asset.meta.id) ??
            retiredMedia.get(asset.meta.id) ??
            standaloneRetiredMedia.get(asset.meta.id)
          if (!meta) continue
          if (meta.type !== asset.blob.type || meta.size !== asset.blob.size)
            throw new LocalizedError(msg('媒体内容与文件信息不一致。'))
          if (await tx.objectStore('assets').getKey(meta.id))
            throw new LocalizedError(msg('媒体 ID 冲突，未覆盖已有文件。'))
          await tx.objectStore('assets').put(asset.blob, meta.id)
        }
        for (const meta of [...retiredMedia.values(), ...standaloneRetiredMedia.values()]) {
          const asset = await tx.objectStore('assets').get(meta.id)
          if (!asset || asset.type !== meta.type || asset.size !== meta.size) throw changed()
        }
        for (let start = 0; start < patches.length; start += 256) {
          await Promise.all(
            patches.slice(start, start + 256).map(async (patch) => {
              const table = tx.objectStore(patch.store)
              const beforeRow =
                retain || captureLocalSync || patch.positionOnly !== undefined
                  ? await table.get(patch.id)
                  : undefined
              // Position-only moves also enter the change log, otherwise snapshot restore
              // would replay the old index. Resolve the previous position before writing.
              if (retain && patch.positionOnly !== undefined) {
                await tx.objectStore('history').put(
                  {
                    revision,
                    store: patch.store,
                    id: patch.id,
                    before: beforeRow,
                  },
                  [revision, patch.store, patch.id],
                )
              } else if (retain)
                await tx.objectStore('history').put(
                  {
                    revision,
                    store: patch.store,
                    id: patch.id,
                    before: beforeRow,
                  },
                  [revision, patch.store, patch.id],
                )
              if (captureLocalSync) {
                if (patch.positionOnly !== undefined) {
                  if (beforeRow && beforeRow.position !== patch.positionOnly) {
                    const beforeJson = toSyncJson(beforeRow.value)
                    recordSyncChange(
                      {
                        store: patch.store,
                        id: patch.id,
                        before: beforeJson,
                        after: beforeJson,
                        position: patch.positionOnly,
                      },
                      beforeRow.position,
                    )
                  }
                } else if (patch.row) {
                  const beforeJson = beforeRow ? toSyncJson(beforeRow.value) : null
                  const afterJson = toSyncJson(patch.row.value)
                  if (
                    !beforeRow ||
                    !sameSyncValue(beforeJson, afterJson) ||
                    beforeRow.position !== patch.row.position
                  ) {
                    recordSyncChange(
                      {
                        store: patch.store,
                        id: patch.id,
                        before: beforeJson,
                        after: afterJson,
                        position: patch.row.position,
                      },
                      beforeRow?.position,
                    )
                  }
                } else if (beforeRow) {
                  recordSyncChange(
                    {
                      store: patch.store,
                      id: patch.id,
                      before: toSyncJson(beforeRow.value),
                      after: null,
                    },
                    beforeRow.position,
                  )
                }
              }
              if (
                patch.store === 'media' &&
                patch.row &&
                !(await tx.objectStore('assets').getKey(patch.id))
              )
                throw new LocalizedError(
                  msg('媒体「{p0}」缺失，未保存修改。', {
                    p0: (patch.row.value as Library['media'][number]).name,
                  }),
                )
              if (patch.positionOnly !== undefined) {
                if (beforeRow)
                  await table.put({ ...beforeRow, position: patch.positionOnly }, patch.id)
              } else if (patch.row) await table.put(patch.row, patch.id)
              else await table.delete(patch.id)
              if (patch.store === 'attempts') {
                if (patch.positionOnly !== undefined) {
                  const summary = await tx.objectStore('attemptSummaries').get(patch.id)
                  if (summary)
                    await tx
                      .objectStore('attemptSummaries')
                      .put({ ...summary, position: patch.positionOnly }, patch.id)
                } else if (patch.row)
                  await tx
                    .objectStore('attemptSummaries')
                    .put(
                      { ...patch.row, value: summarizeAttempt(patch.row.value as Attempt) },
                      patch.id,
                    )
                else await tx.objectStore('attemptSummaries').delete(patch.id)
              }
            }),
          )
        }
        if (syncApply && activeSync && appliedNextClock) {
          for (const [namespace, entries] of Object.entries(syncApply.values ?? {})) {
            for (const [id, value] of Object.entries(entries)) {
              validateSyncValueKey(namespace, id)
              if (value === null) {
                await tx.objectStore('syncValues').delete([namespace, id])
              } else {
                await tx.objectStore('syncValues').put({ namespace, id, value }, [namespace, id])
              }
            }
          }
          let nextClock = appliedNextClock
          for (const batch of splitSyncChanges(syncApply.resolutions)) {
            const { event, nextClock: afterResolution } = buildBoundedLocalEvent(
              activeSync.groupId,
              activeSync.deviceId,
              nextClock,
              batch,
            )
            await tx.objectStore('syncEvents').put(event, event.id)
            nextClock = afterResolution
          }
          await tx.objectStore('syncState').put({ ...activeSync, clock: nextClock }, 'main')
        } else if (captureLocalSync && activeSync && syncChangeMap.size > 0) {
          const orderedChanges = [...syncChangeMap.values()]
            .map((entry) => entry.change)
            .sort(
              (a, b) =>
                (a.store < b.store ? -1 : a.store > b.store ? 1 : 0) ||
                (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
            )
          let nextClock = activeSync.clock
          for (const batch of splitSyncChanges(orderedChanges)) {
            const { event, nextClock: afterBatch } = buildBoundedLocalEvent(
              activeSync.groupId,
              activeSync.deviceId,
              nextClock,
              batch,
            )
            await tx.objectStore('syncEvents').put(event, event.id)
            nextClock = afterBatch
          }
          await tx.objectStore('syncState').put({ ...activeSync, clock: nextClock }, 'main')
        }
        await tx.objectStore('meta').put({ revision, counts: counts(next) }, 'main')
        if (options.operationHistory !== undefined && operationHistory !== undefined)
          await tx.objectStore('operationHistory').put(operationHistory, 'main')
        const deletedAssets =
          expired ||
          options.retired !== undefined ||
          syncApply !== undefined ||
          patches.some((patch) => patch.store === 'media')
            ? await collectUnusedAssets(tx)
            : []
        await tx.done
        for (const id of deletedAssets) assetHashCache.delete(id)
        for (const entry of promotedHashes) {
          cacheAssetHash(entry.id, { size: entry.size, mime: entry.mime, hash: entry.hash })
        }
        return remember({ revision, library: next, operationHistory }, patches)
      } catch (error) {
        await abort(tx)
        throw error
      }
    },
    async getAttempt(id: string, expectedRevision = cached?.revision, signal?: AbortSignal) {
      signal?.throwIfAborted()
      const tx = (await getDatabase()).transaction(['meta', 'attempts'], 'readonly')
      const [meta, row] = await Promise.all([
        tx.objectStore('meta').get('main') as Promise<Metadata | undefined>,
        tx.objectStore('attempts').get(id),
      ])
      await tx.done
      signal?.throwIfAborted()
      if (meta?.revision !== expectedRevision) throw changed()
      if (!row) throw new LocalizedError(msg('提交记录已不存在，请刷新后重试。'))
      return attemptSchema.parse(row.value)
    },
    async readAttemptBatch(offset: number, expectedRevision: number, signal?: AbortSignal) {
      signal?.throwIfAborted()
      const tx = (await getDatabase()).transaction(['meta', 'attempts'], 'readonly')
      const [meta, rows] = await Promise.all([
        tx.objectStore('meta').get('main') as Promise<Metadata | undefined>,
        tx.objectStore('attempts').index('position').getAll(IDBKeyRange.lowerBound(offset), 128),
      ])
      await tx.done
      signal?.throwIfAborted()
      if (meta?.revision !== expectedRevision) throw changed()
      return rows.map((row, index) => {
        if (row.position !== offset + index) throw changed()
        return attemptSchema.parse(row.value)
      })
    },
    async completeLibrary() {
      if (!cached) await this.load()
      const { library, revision } = cached!
      const attempts: Attempt[] = []
      while (attempts.length < library.attempts.length) {
        const batch = await this.readAttemptBatch(attempts.length, revision)
        if (!batch.length) throw changed()
        attempts.push(...batch)
      }
      return librarySchema.parse({ ...library, attempts })
    },
    async backupNow(force = false, now = new Date()) {
      const db = await getDatabase(),
        tx = db.transaction(stores, 'readwrite')
      try {
        const meta = await migrate(tx)
        const deletedAssets = (await checkpoint(
          tx,
          meta,
          force ? REASON_MANUAL : REASON_SCHEDULED,
          now,
          force,
        ))
          ? await collectUnusedAssets(tx)
          : []
        await tx.done
        for (const id of deletedAssets) assetHashCache.delete(id)
      } catch (error) {
        await abort(tx)
        throw error
      }
    },
    async createCheckpoint(
      input: CheckpointCreateInput = {},
      now = new Date(),
    ): Promise<CheckpointCreateResult> {
      const label = normalizeCheckpointText(input.label, 120)
      const note = normalizeCheckpointText(input.note, 1000)
      const pinned = Boolean(input.pinned)
      const db = await getDatabase(),
        tx = db.transaction(stores, 'readwrite')
      try {
        const meta = await migrate(tx)
        const existingRows = (await tx.objectStore('checkpoints').getAll()).map(
          normalizeCheckpointRow,
        )
        const existing = existingRows.find(
          (entry) => entry.revision === meta.revision && !entry.legacy,
        )
        let created = false
        let targetId: string
        let deletedAssets: string[] = []
        if (existing) {
          targetId = existing.id
        } else {
          targetId = crypto.randomUUID()
          const entry: StoredCheckpoint = {
            id: targetId,
            createdAt: now.toISOString(),
            revision: meta.revision,
            reason: REASON_MANUAL,
            cards: meta.counts.cards,
            notes: meta.counts.notes,
            sources: meta.counts.sources,
            kind: 'manual',
            label,
            note,
            pinned,
          }
          await tx.objectStore('checkpoints').put(entry, entry.id)
          if (await prune(tx, now)) deletedAssets = await collectUnusedAssets(tx)
          created = true
        }
        const rows = (await tx.objectStore('checkpoints').getAll())
          .map(normalizeCheckpointRow)
          .sort(newest)
        const revBytes = await historyBytesByRevisionInTx(tx)
        const row = rows.find((entry) => entry.id === targetId)
        if (!row) throw new LocalizedError(msg('该快照已被清理，请重新打开备份列表。'))
        const summary = toBackupSummary(row, rows, revBytes)
        await tx.done
        for (const id of deletedAssets) assetHashCache.delete(id)
        return { created, checkpoint: summary }
      } catch (error) {
        await abort(tx)
        throw error
      }
    },
    async listBackups(): Promise<BackupSummary[]> {
      const db = await getDatabase()
      const tx = db.transaction(['checkpoints', 'history', 'retiredChanges'], 'readonly')
      const [rawRows, revBytes] = await Promise.all([
        tx.objectStore('checkpoints').getAll(),
        historyBytesByRevisionInTx(tx),
      ])
      await tx.done
      const rows = rawRows.map(normalizeCheckpointRow).sort(newest)
      return rows.map((row) => toBackupSummary(row, rows, revBytes))
    },
    async listCheckpoints(): Promise<CheckpointListResult> {
      const db = await getDatabase()
      const tx = db.transaction(['checkpoints', 'history', 'retiredChanges', 'meta'], 'readonly')
      const [rawRows, revBytes, policy] = await Promise.all([
        tx.objectStore('checkpoints').getAll(),
        historyBytesByRevisionInTx(tx),
        readPolicyInTx(tx),
      ])
      await tx.done
      const rows = rawRows.map(normalizeCheckpointRow).sort(newest)
      let totalHistoryBytes = 0
      for (const bytes of revBytes.values()) totalHistoryBytes += bytes
      return {
        checkpoints: rows.map((row) => toBackupSummary(row, rows, revBytes)),
        totalHistoryBytes,
        policy,
      }
    },
    async updateCheckpoint(input: CheckpointUpdateInput): Promise<BackupSummary> {
      if (
        !input.id ||
        (input.label === undefined && input.note === undefined && input.pinned === undefined)
      )
        throw new Error('invalid-data')
      const nextLabel =
        input.label === undefined ? undefined : normalizeCheckpointText(input.label, 120)
      const nextNote =
        input.note === undefined ? undefined : normalizeCheckpointText(input.note, 1000)
      const db = await getDatabase(),
        tx = db.transaction(['checkpoints', 'history', 'retiredChanges'], 'readwrite')
      try {
        const existing = await tx.objectStore('checkpoints').get(input.id)
        if (!existing) throw new LocalizedError(msg('该快照已被清理，请重新打开备份列表。'))
        const normalized = normalizeCheckpointRow(existing)
        const updated: StoredCheckpoint = {
          ...normalized,
          label: nextLabel === undefined ? normalized.label : nextLabel,
          note: nextNote === undefined ? normalized.note : nextNote,
          pinned: input.pinned === undefined ? normalized.pinned : Boolean(input.pinned),
          ...(existing.legacy ? { legacy: true } : {}),
        }
        await tx.objectStore('checkpoints').put(updated, updated.id)
        const rows = (await tx.objectStore('checkpoints').getAll())
          .map(normalizeCheckpointRow)
          .sort(newest)
        const revBytes = await historyBytesByRevisionInTx(tx)
        const row = rows.find((entry) => entry.id === input.id)!
        const summary = toBackupSummary(row, rows, revBytes)
        await tx.done
        return summary
      } catch (error) {
        await abort(tx)
        throw error
      }
    },
    async deleteCheckpoints(ids: string[]): Promise<CheckpointDeleteResult> {
      if (!ids.length || ids.length > 500 || new Set(ids).size !== ids.length)
        throw new Error('invalid-data')
      const db = await getDatabase(),
        tx = db.transaction(stores, 'readwrite')
      try {
        const rows = (await tx.objectStore('checkpoints').getAll()).map(normalizeCheckpointRow)
        const revBytes = await historyBytesByRevisionInTx(tx)
        const requested = new Set(ids)
        const existing = new Set(rows.filter((row) => requested.has(row.id)).map((row) => row.id))
        const legacyBytes = new Map<string, number>()
        for (const row of rows) {
          if (row.legacy && existing.has(row.id)) {
            const legacy = await tx.objectStore('backups').get(row.id)
            if (legacy) legacyBytes.set(row.id, utf8ByteLength(legacy))
          }
        }
        const freedBytes = computeFreedHistoryBytes(rows, existing, revBytes, legacyBytes)
        for (const row of rows) {
          if (existing.has(row.id)) {
            await tx.objectStore('checkpoints').delete(row.id)
            if (row.legacy) await tx.objectStore('backups').delete(row.id)
          }
        }
        let deletedAssets: string[] = []
        if (existing.size > 0) {
          const remaining = rows.filter((row) => !existing.has(row.id))
          await truncateUnreachableHistory(tx, remaining)
          deletedAssets = await collectUnusedAssets(tx)
        }
        await tx.done
        for (const id of deletedAssets) assetHashCache.delete(id)
        return { deleted: existing.size, freedBytes }
      } catch (error) {
        await abort(tx)
        throw error
      }
    },
    async pruneCheckpoints(
      rules: CheckpointPruneRules,
      dryRun = false,
      now = new Date(),
    ): Promise<CheckpointPruneResult> {
      const parsed = checkpointPruneRulesSchema.parse(rules)
      const db = await getDatabase(),
        tx = db.transaction(
          dryRun ? ['checkpoints', 'backups', 'history', 'retiredChanges'] : stores,
          dryRun ? 'readonly' : 'readwrite',
        )
      try {
        const rows = (await tx.objectStore('checkpoints').getAll())
          .map(normalizeCheckpointRow)
          .sort(newest)
        const revBytes = await historyBytesByRevisionInTx(tx)
        const matchedIds = selectPruneCheckpointIds(rows, parsed, now)
        const matchedSet = new Set(matchedIds)
        const legacyBytes = new Map<string, number>()
        for (const row of rows) {
          if (row.legacy && matchedSet.has(row.id)) {
            const legacy = await tx.objectStore('backups').get(row.id)
            if (legacy) legacyBytes.set(row.id, utf8ByteLength(legacy))
          }
        }
        const freedBytes = computeFreedHistoryBytes(rows, matchedSet, revBytes, legacyBytes)
        let deletedAssets: string[] = []
        if (!dryRun && matchedIds.length > 0) {
          const writeTx = tx as Transaction
          for (const row of rows) {
            if (matchedSet.has(row.id)) {
              await writeTx.objectStore('checkpoints').delete(row.id)
              if (row.legacy) await writeTx.objectStore('backups').delete(row.id)
            }
          }
          const remaining = rows.filter((row) => !matchedSet.has(row.id))
          await truncateUnreachableHistory(writeTx, remaining)
          deletedAssets = await collectUnusedAssets(writeTx)
        }
        await tx.done
        for (const id of deletedAssets) assetHashCache.delete(id)
        return { ids: matchedIds, deleted: matchedIds.length, freedBytes, dryRun }
      } catch (error) {
        await abort(tx)
        throw error
      }
    },
    async getCheckpointPolicy(): Promise<CheckpointPolicy> {
      const tx = (await getDatabase()).transaction(['meta'], 'readonly')
      const policy = await readPolicyInTx(tx)
      await tx.done
      return policy
    },
    async setCheckpointPolicy(policy: CheckpointPolicy): Promise<CheckpointPolicy> {
      const parsed = checkpointPolicySchema.parse(policy)
      const db = await getDatabase(),
        tx = db.transaction(['meta'], 'readwrite')
      try {
        await tx.objectStore('meta').put(parsed, 'checkpointPolicy')
        await tx.done
        return parsed
      } catch (error) {
        await abort(tx)
        throw error
      }
    },
    async diffCheckpoint(id: string, offset = 0, limit = 50): Promise<CheckpointDiffResult> {
      const db = await getDatabase()
      const tx = db.transaction(['checkpoints', 'backups', 'history', ...recordStores], 'readonly')
      try {
        const cp = await tx.objectStore('checkpoints').get(id)
        if (!cp) throw new LocalizedError(msg('该快照已被清理，请重新打开备份列表。'))
        const currentTables = new Map<RecordStore, Map<string, Row>>()
        const snapshotTables = new Map<RecordStore, Map<string, Row>>()
        for (const store of recordStores) {
          const all = await tx.objectStore(store).getAll()
          currentTables.set(store, new Map(all.map((row) => [row.id, row])))
          snapshotTables.set(store, new Map(all.map((row) => [row.id, row])))
        }
        let snapshotLib: Library
        if (cp.legacy) {
          const entry = await tx.objectStore('backups').get(id)
          snapshotLib = migrateLibrary(entry!.library)
        } else {
          let cursor = await tx
            .objectStore('history')
            .index('revision')
            .openCursor(IDBKeyRange.lowerBound(cp.revision, true), 'prev')
          while (cursor) {
            const change = cursor.value
            const table = snapshotTables.get(change.store)!
            if (change.before) table.set(change.id, change.before)
            else table.delete(change.id)
            cursor = await cursor.continue()
          }
          const built = emptyLibrary()
          for (const store of recordStores)
            (built[store] as Entity[]) = [...snapshotTables.get(store)!.values()]
              .sort((a, b) => a.position - b.position)
              .map((row) => row.value)
          snapshotLib = librarySchema.parse(built)
        }
        const currentLib = emptyLibrary()
        for (const store of recordStores)
          (currentLib[store] as Entity[]) = [...currentTables.get(store)!.values()]
            .sort((a, b) => a.position - b.position)
            .map((row) => row.value)
        await tx.done
        return computeCheckpointDiff(snapshotLib, currentLib, offset, limit)
      } catch (error) {
        await abort(tx)
        throw error
      }
    },
    async exportCheckpoint(id: string): Promise<CheckpointExportPayload> {
      const [list, library, retired] = await Promise.all([
        this.listBackups(),
        this.getBackup(id),
        this.retiredNotes(id).catch(() => [] as RetiredNote[]),
      ])
      const meta = list.find((entry) => entry.id === id)
      if (!meta) throw new LocalizedError(msg('该快照已被清理，请重新打开备份列表。'))
      return { checkpoint: meta, library, retired }
    },
    async getStorageBreakdown(): Promise<StorageBreakdown> {
      const db = await getDatabase()
      const tx = db.transaction(
        [
          'assets',
          'history',
          'retiredChanges',
          'retiredNotes',
          'retiredMedia',
          'backups',
          ...recordStores,
        ],
        'readonly',
      )
      let dbBytes = 0
      for (const store of recordStores) {
        const rows = await tx.objectStore(store).getAll()
        for (const row of rows) dbBytes += utf8ByteLength(row)
      }
      const revBytes = await historyBytesByRevisionInTx(tx)
      let historyBytes = 0
      for (const bytes of revBytes.values()) historyBytes += bytes
      const legacyBackups = await tx.objectStore('backups').getAll()
      for (const entry of legacyBackups) historyBytes += utf8ByteLength(entry)
      const [retiredNotesRows, retiredMediaRows, assetBlobs] = await Promise.all([
        tx.objectStore('retiredNotes').getAll(),
        tx.objectStore('retiredMedia').getAll(),
        tx.objectStore('assets').getAll(),
      ])
      await tx.done
      let retiredBytes = 0
      for (const row of retiredNotesRows) retiredBytes += utf8ByteLength(row)
      for (const row of retiredMediaRows) retiredBytes += utf8ByteLength(row)
      const attachmentsBytes = assetBlobs.reduce((sum, blob) => sum + (blob?.size ?? 0), 0)
      return {
        dbBytes: dbBytes + historyBytes + retiredBytes,
        historyBytes,
        attachmentsBytes,
        retiredBytes,
        trashBytes: 0,
      }
    },
    async purgeRetiredNotes(ids: string[]): Promise<RetiredPurgeResult> {
      if (!ids.length || ids.length > 500 || new Set(ids).size !== ids.length)
        throw new Error('invalid-data')
      const db = await getDatabase(),
        tx = db.transaction(stores, 'readwrite')
      try {
        for (const id of ids) {
          if (await tx.objectStore('notes').get(id)) throw changed()
        }
        const beforeNotes = await tx.objectStore('retiredNotes').getAll()
        const beforeMedia = await tx.objectStore('retiredMedia').getAll()
        const beforeChanges = await tx.objectStore('retiredChanges').getAll()
        const sumRows = (rows: readonly unknown[]) =>
          rows.reduce<number>((sum, row) => sum + utf8ByteLength(row), 0)
        const beforeBytes = sumRows(beforeNotes) + sumRows(beforeMedia) + sumRows(beforeChanges)

        const targetSet = new Set(ids)
        let purged = 0
        for (const id of ids) {
          const existing = await tx.objectStore('retiredNotes').get(id)
          if (existing) {
            await tx.objectStore('retiredNotes').delete(id)
            purged += 1
          }
        }
        const remainingNotes = await tx.objectStore('retiredNotes').getAll()
        const referencedMedia = new Set<string>()
        for (const entry of remainingNotes) {
          for (const meta of entry.media) referencedMedia.add(meta.id)
          if (entry.note) {
            for (const m of entry.note.frontMedia) referencedMedia.add(m)
            for (const m of entry.note.backMedia) referencedMedia.add(m)
            for (const ref of entry.note.inlineMedia ?? []) referencedMedia.add(ref.mediaId)
          }
        }
        for (const meta of beforeMedia) {
          if (!referencedMedia.has(meta.id)) {
            await tx.objectStore('retiredMedia').delete(meta.id)
          }
        }
        for (const change of beforeChanges) {
          if (targetSet.has(change.id)) {
            await tx.objectStore('retiredChanges').delete([change.revision, change.id])
          }
        }
        const deletedAssets = await collectUnusedAssets(tx)
        const afterNotes = await tx.objectStore('retiredNotes').getAll()
        const afterMedia = await tx.objectStore('retiredMedia').getAll()
        const afterChanges = await tx.objectStore('retiredChanges').getAll()
        const afterBytes = sumRows(afterNotes) + sumRows(afterMedia) + sumRows(afterChanges)
        await tx.done
        for (const id of deletedAssets) assetHashCache.delete(id)
        return { purged, freedBytes: Math.max(0, beforeBytes - afterBytes) }
      } catch (error) {
        await abort(tx)
        throw error
      }
    },
    async getBackup(id: string): Promise<Library> {
      const db = await getDatabase()
      const tx = db.transaction(['checkpoints', 'backups', 'history', ...recordStores], 'readonly')
      try {
        const checkpoint = await tx.objectStore('checkpoints').get(id)
        if (!checkpoint) throw new LocalizedError(msg('该快照已被清理，请重新打开备份列表。'))
        if (checkpoint.legacy) {
          const entry = await tx.objectStore('backups').get(id)
          await tx.done
          return migrateLibrary(entry!.library)
        }
        const tables = new Map<RecordStore, Map<string, Row>>()
        for (const store of recordStores)
          tables.set(
            store,
            new Map((await tx.objectStore(store).getAll()).map((row) => [row.id, row])),
          )
        let cursor = await tx
          .objectStore('history')
          .index('revision')
          .openCursor(IDBKeyRange.lowerBound(checkpoint.revision, true), 'prev')
        while (cursor) {
          const change = cursor.value,
            table = tables.get(change.store)!
          if (change.before) table.set(change.id, change.before)
          else table.delete(change.id)
          cursor = await cursor.continue()
        }
        const library = emptyLibrary()
        for (const store of recordStores)
          (library[store] as Entity[]) = [...tables.get(store)!.values()]
            .sort((a, b) => a.position - b.position)
            .map((row) => row.value)
        await tx.done
        return librarySchema.parse(library)
      } catch (error) {
        await abort(tx)
        throw error
      }
    },
    async queryCards(
      filter: SearchFilter,
      page = 1,
      now = new Date(),
      includeStudy = true,
      signal?: AbortSignal,
    ): Promise<CardPage> {
      signal?.throwIfAborted()
      const db = await getDatabase()
      const tx = db.transaction(['decks', 'notes', 'cards', 'studySettings'], 'readonly')
      const simple = !filter.query.trim() && filter.state === 'all' && !includeStudy
      const preloadAllNotes = !simple && !filter.deckId
      const [deckRows, settingsRows, allNoteRows] = await Promise.all([
        tx.objectStore('decks').getAll(),
        tx.objectStore('studySettings').getAll(),
        preloadAllNotes ? tx.objectStore('notes').getAll() : Promise.resolve(undefined),
      ])
      const decks = deckRows.map((row) => row.value) as Library['decks']
      const settings = studySettings({
        studySettings: settingsRows.map((row) => row.value) as Library['studySettings'],
      })
      const matches = compileSearch(decks, filter, now, settings)
      const result: CardPage = { cards: [], total: 0, eligible: 0, studyIds: [] }
      const notes = new Map<string, Library['notes'][number]>(
        allNoteRows?.map((row) => [row.id, row.value as Library['notes'][number]]) ?? [],
      )
      const notesStore = tx.objectStore('notes')
      const source = filter.deckId
        ? tx.objectStore('cards').index('deckId')
        : tx.objectStore('cards').index('position')
      const range = filter.deckId
        ? IDBKeyRange.bound([filter.deckId, 0], [filter.deckId, Infinity])
        : undefined
      let cursor = await source.openCursor(range)
      const offset = (Math.max(1, page) - 1) * 50
      if (simple) {
        result.total = await source.count(range)
        if (cursor && offset) cursor = await cursor.advance(offset)
      }
      const batchSize = simple ? 50 : 128
      while (cursor && !signal?.aborted) {
        const batch: Library['cards'][number][] = []
        while (cursor && batch.length < batchSize && !signal?.aborted) {
          batch.push(cursor.value.value as Library['cards'][number])
          if (simple && result.cards.length + batch.length >= 50) {
            cursor = null
            break
          }
          cursor = await cursor.continue()
        }
        if (signal?.aborted) break
        if (!preloadAllNotes) {
          const missingIds = new Set<string>()
          for (const card of batch) if (!notes.has(card.noteId)) missingIds.add(card.noteId)
          if (missingIds.size) {
            const fetched = await Promise.all([...missingIds].map((id) => notesStore.get(id)))
            for (const row of fetched) {
              if (row) notes.set(row.id, row.value as Library['notes'][number])
            }
          }
        }
        for (const card of batch) {
          const note = notes.get(card.noteId)!
          const view = renderCard(card, note)
          if (matches(view)) {
            if ((simple || result.total >= offset) && result.cards.length < 50)
              result.cards.push(view)
            if (!simple) result.total++
            if (includeStudy && available(card, now, settings)) {
              result.eligible++
              if (result.studyIds.length < 500) result.studyIds.push(card.id)
            }
          }
          if (simple && result.cards.length === 50) break
        }
        if (simple && result.cards.length === 50) break
      }
      await tx.done
      signal?.throwIfAborted()
      return result
    },
    async getMedia(id: string) {
      return (await getDatabase()).get('assets', id)
    },
    async readSyncConfig<T = unknown>(key: string): Promise<T | undefined> {
      return (await (await getDatabase()).get('syncConfig', key)) as T | undefined
    },
    async writeSyncConfig(key: string, value: unknown): Promise<void> {
      await (await getDatabase()).put('syncConfig', value, key)
    },
    async deleteSyncConfig(key: string): Promise<void> {
      await (await getDatabase()).delete('syncConfig', key)
    },
    async readSyncValue<T = unknown>(namespace: string, id: string): Promise<T | undefined> {
      validateSyncValueKey(namespace, id)
      const record = await (await getDatabase()).get('syncValues', [namespace, id])
      return record?.value as T | undefined
    },
    async listSyncValues(namespace: string): Promise<Record<string, unknown>> {
      const rows = await (
        await getDatabase()
      ).getAll('syncValues', IDBKeyRange.bound([namespace, ''], [namespace, '\uffff']))
      const result: Record<string, unknown> = {}
      for (const row of rows) {
        if (row.namespace === namespace) result[row.id] = row.value
      }
      return result
    },
    async writeSyncValue(namespace: string, id: string, value: unknown | null): Promise<void> {
      validateSyncValueKey(namespace, id)
      const after = value === undefined || value === null ? null : toSyncJson(value)
      const db = await getDatabase()
      const tx = db.transaction(['syncValues', 'syncState', 'syncEvents'], 'readwrite')
      try {
        const valuesStore = tx.objectStore('syncValues')
        const existing = await valuesStore.get([namespace, id])
        const before = existing ? toSyncJson(existing.value) : null
        if (sameSyncValue(before, after)) {
          await tx.done
          return
        }
        if (after === null) {
          await valuesStore.delete([namespace, id])
        } else {
          await valuesStore.put({ namespace, id, value: after }, [namespace, id])
        }
        const activeSync = await tx.objectStore('syncState').get('main')
        if (activeSync) {
          const change: SyncChange = {
            store: `values:${namespace}`,
            id,
            before,
            after,
            ...(after !== null ? { position: 0 } : {}),
          }
          const { event, nextClock } = buildBoundedLocalEvent(
            activeSync.groupId,
            activeSync.deviceId,
            activeSync.clock,
            [change],
          )
          await tx.objectStore('syncEvents').put(event, event.id)
          await tx.objectStore('syncState').put({ ...activeSync, clock: nextClock }, 'main')
        }
        await tx.done
      } catch (error) {
        await abort(tx)
        throw error
      }
    },
    async ensureSyncIdentity(generate: () => string): Promise<string> {
      const db = await getDatabase()
      const tx = db.transaction('syncConfig', 'readwrite')
      try {
        const store = tx.objectStore('syncConfig')
        const existing = (await store.get('identity')) as { id?: unknown } | undefined
        if (existing && typeof existing.id === 'string' && isValidDeviceId(existing.id)) {
          await tx.done
          return existing.id
        }
        const id = generate()
        await store.put({ id }, 'identity')
        await tx.done
        return id
      } catch (error) {
        await abort(tx)
        throw error
      }
    },
    async syncRequest(method: string, payload: Record<string, unknown> = {}): Promise<unknown> {
      const db = await getDatabase()
      switch (method) {
        case 'journal/status': {
          const tx = db.transaction(['syncState', 'syncEvents'], 'readonly')
          const result = await readSyncStatusInTx(tx)
          await tx.done
          return result
        }
        case 'start': {
          const groupId = String(payload.groupId ?? '')
          const deviceId = String(payload.deviceId ?? '')
          const clearPristineStarter = payload.clearPristineStarter === true
          if (!isValidUuid(groupId) || !isValidDeviceId(deviceId)) {
            throw new Error('sync-invalid-data')
          }
          const tx = db.transaction(stores, 'readwrite')
          let clearedRevision: number | null = null
          try {
            await migrate(tx)
            const existing = await tx.objectStore('syncState').get('main')
            if (existing) {
              if (existing.groupId !== groupId) throw new Error('sync-already-grouped')
              const status = await readSyncStatusInTx(tx)
              await tx.done
              return status
            }
            let snap = await buildSyncSnapshotInTx(tx)
            if (clearPristineStarter) {
              const hasRetired = Object.values(snap.retired).some(
                (rows) => Object.keys(rows ?? {}).length > 0,
              )
              if (!hasRetired && isPristineStarterLibrary(libraryFromSnapshot(snap))) {
                for (const storeName of [
                  'decks',
                  'notes',
                  'cards',
                  'media',
                  'assets',
                  'studySettings',
                  'studyActivity',
                  'studyEvents',
                  'backups',
                  'checkpoints',
                  'history',
                  'operationHistory',
                ] as const) {
                  await tx.objectStore(storeName).clear()
                }
                const oldMeta = (await tx.objectStore('meta').get('main')) as Metadata | undefined
                clearedRevision = (oldMeta?.revision ?? 0) + 1
                await tx
                  .objectStore('meta')
                  .put({ revision: clearedRevision, counts: counts(emptyLibrary()) }, 'main')
                snap = await buildSyncSnapshotInTx(tx)
              }
            }
            let clock: SyncClock = {}
            const baseline: SyncChange[] = []
            for (const section of ['records', 'values', 'retired'] as const) {
              for (const [store, rows] of Object.entries(snap[section])) {
                const encodedStore = section === 'records' ? store : `${section}:${store}`
                for (const [id, row] of Object.entries(rows)) {
                  baseline.push({
                    store: encodedStore,
                    id,
                    before: null,
                    after: row.value,
                    position: row.position,
                  })
                }
              }
            }
            for (const retiredNote of await tx.objectStore('retiredNotes').getAll()) {
              if (retiredNote.document?.raw !== undefined) {
                const encoded = textEncoder.encode(retiredNote.document.raw)
                await tx
                  .objectStore('syncDocuments')
                  .put(
                    { hash: retiredNote.document.hash, size: encoded.byteLength, data: encoded },
                    retiredNote.document.hash,
                  )
              }
            }
            for (const batch of splitSyncChanges(baseline)) {
              const { event, nextClock } = buildBoundedLocalEvent(groupId, deviceId, clock, batch)
              await tx.objectStore('syncEvents').put(event, event.id)
              clock = nextClock
            }
            await tx.objectStore('syncState').put({ groupId, deviceId, clock }, 'main')
            const status = await readSyncStatusInTx(tx)
            await tx.done
            if (clearedRevision !== null) {
              remember({ revision: clearedRevision, library: emptyLibrary() })
            }
            return status
          } catch (error) {
            await abort(tx)
            throw error
          }
        }
        case 'leave': {
          const tx = db.transaction(stores, 'readwrite')
          try {
            const state = await tx.objectStore('syncState').get('main')
            if (state) {
              for (const event of await tx.objectStore('syncEvents').getAll()) {
                await tx.objectStore('syncArchives').put(event, [state.groupId, event.id])
              }
            }
            await tx.objectStore('syncEvents').clear()
            await tx.objectStore('syncState').delete('main')
            await tx.objectStore('syncChunks').clear()
            await tx.objectStore('syncMediaBlobs').clear()
            await tx.objectStore('syncDocuments').clear()
            await tx.done
            return { groupId: null, clock: {}, pending: 0, receivedClock: {} }
          } catch (error) {
            await abort(tx)
            throw error
          }
        }
        case 'snapshot': {
          const tx = db.transaction(stores, 'readwrite')
          try {
            const meta = await migrate(tx)
            const snap = await buildSyncSnapshotInTx(tx)
            const status = await readSyncStatusInTx(tx)
            await tx.done
            return { snapshot: snap, status, revision: meta.revision }
          } catch (error) {
            await abort(tx)
            throw error
          }
        }
        case 'journal/list': {
          const clock = parseSyncClock(payload.clock ?? {})
          const limit = typeof payload.limit === 'number' ? payload.limit : 128
          if (!Number.isSafeInteger(limit) || limit < 1 || limit > 256) {
            throw new Error('sync-invalid-data')
          }
          const events = (await db.getAll('syncEvents'))
            .filter((event) => event.sequence > (clock[event.deviceId] ?? 0))
            .sort(
              (a, b) =>
                (a.deviceId < b.deviceId ? -1 : a.deviceId > b.deviceId ? 1 : 0) ||
                a.sequence - b.sequence,
            )
          const selected: SyncEvent[] = []
          let bytes = 0
          for (const event of events) {
            if (selected.length >= limit) break
            const size = textEncoder.encode(JSON.stringify(event)).byteLength
            if (bytes + size > SYNC_LIST_BATCH_MAX_BYTES && selected.length > 0) break
            bytes += size
            selected.push(event)
          }
          return selected
        }
        case 'journal/receive': {
          const rawEvents = payload.events
          if (!Array.isArray(rawEvents) || rawEvents.length > 256) {
            throw new Error('sync-event-limit')
          }
          let totalBytes = 0
          for (const raw of rawEvents) {
            const eventBytes = textEncoder.encode(JSON.stringify(raw)).byteLength
            if (eventBytes > SYNC_EVENT_MAX_BYTES) throw new Error('sync-event-limit')
            totalBytes += eventBytes
            if (totalBytes > 64 * 1024 * 1024) throw new Error('sync-event-limit')
          }
          const tx = db.transaction(['syncState', 'syncEvents'], 'readwrite')
          try {
            const state = await tx.objectStore('syncState').get('main')
            if (!state) throw new Error('sync-not-enabled')
            const validated = parseSyncEvents(rawEvents, state.groupId)
            for (const event of validated) {
              const prior = await tx.objectStore('syncEvents').get(event.id)
              if (prior) {
                if (!sameSyncValue(prior, event)) throw new Error('sync-event-identity-conflict')
              } else {
                await tx.objectStore('syncEvents').put(event, event.id)
              }
            }
            const { receivedClock } = await scanSyncEventsClockInTx(tx)
            await tx.done
            return { receivedClock }
          } catch (error) {
            await abort(tx)
            throw error
          }
        }
        case 'objects/info': {
          if (payload.object !== undefined) {
            const meta = parseObjectMeta(payload.object)
            const totalChunks = chunkCountForSize(meta.size)
            if (meta.kind === 'media') {
              const existingAsset = await db.get('assets', meta.id)
              if (existingAsset) {
                const existingHash = await hashAssetBlob(meta.id, existingAsset)
                if (
                  existingHash === meta.hash &&
                  existingAsset.size === meta.size &&
                  existingAsset.type === meta.mime
                ) {
                  return {
                    complete: true,
                    received: Array.from({ length: totalChunks }, (_, i) => i),
                    chunkSize: CHUNK_SIZE,
                  }
                }
                throw new Error('sync-object-conflict')
              }
              const staged = await db.get('syncMediaBlobs', meta.id)
              if (staged) {
                if (
                  staged.hash === meta.hash &&
                  staged.size === meta.size &&
                  staged.mime === meta.mime
                ) {
                  return {
                    complete: true,
                    received: Array.from({ length: totalChunks }, (_, i) => i),
                    chunkSize: CHUNK_SIZE,
                  }
                }
                throw new Error('sync-object-conflict')
              }
            } else {
              const doc = await db.get('syncDocuments', meta.hash)
              if (doc && doc.size === meta.size) {
                return {
                  complete: true,
                  received: Array.from({ length: totalChunks }, (_, i) => i),
                  chunkSize: CHUNK_SIZE,
                }
              }
            }
            const key = objectStorageKey(meta)
            const keys = await db.getAllKeys(
              'syncChunks',
              IDBKeyRange.bound([key, 0], [key, Infinity]),
            )
            const chunks = keys
              .map(([, offset]) => Math.floor(offset / CHUNK_SIZE))
              .sort((a, b) => a - b)
            return { complete: false, received: chunks, chunkSize: CHUNK_SIZE }
          }
          // Full local object inventory
          const includeStaged = payload.includeStaged === true
          const mediaRows = await db.getAll('media')
          const retiredNotes = await db.getAll('retiredNotes')
          const standaloneRetiredMedia = await db.getAll('retiredMedia')
          const stagedMedia = includeStaged ? await db.getAll('syncMediaBlobs') : []
          const stagedDocs = includeStaged ? await db.getAll('syncDocuments') : []
          const objects = new Map<string, SyncObjectMeta>()

          const mediaMetas = new Map<string, Library['media'][number]>()
          for (const row of mediaRows) {
            const meta = row.value as Library['media'][number]
            mediaMetas.set(meta.id, meta)
          }
          for (const retired of retiredNotes) {
            for (const meta of retired.media) mediaMetas.set(meta.id, meta)
            if (retired.document?.raw !== undefined) {
              const bytes = textEncoder.encode(retired.document.raw)
              const obj: SyncObjectMeta = {
                kind: 'document',
                id: retired.document.hash,
                mime: 'text/markdown',
                hash: retired.document.hash,
                size: bytes.byteLength,
              }
              objects.set(objectStorageKey(obj), obj)
            }
          }
          for (const meta of standaloneRetiredMedia) mediaMetas.set(meta.id, meta)
          for (const meta of mediaMetas.values()) {
            const blob = await db.get('assets', meta.id)
            if (!blob) continue
            const hash = await hashAssetBlob(meta.id, blob)
            const obj: SyncObjectMeta = {
              kind: 'media',
              id: meta.id,
              mime: meta.type,
              hash,
              size: blob.size,
            }
            objects.set(objectStorageKey(obj), obj)
          }
          for (const staged of stagedMedia) {
            const obj: SyncObjectMeta = {
              kind: 'media',
              id: staged.id,
              mime: staged.mime,
              hash: staged.hash,
              size: staged.size,
            }
            objects.set(objectStorageKey(obj), obj)
          }
          for (const doc of stagedDocs) {
            const obj: SyncObjectMeta = {
              kind: 'document',
              id: doc.hash,
              mime: 'text/markdown',
              hash: doc.hash,
              size: doc.size,
            }
            objects.set(objectStorageKey(obj), obj)
          }
          return { objects: [...objects.values()], chunkSize: CHUNK_SIZE }
        }
        case 'objects/read': {
          const meta = parseObjectMeta(payload.object)
          const offset = Number(payload.offset)
          const expectedLen = expectedChunkLength(meta.size, offset)
          let slice: Uint8Array
          if (meta.kind === 'media') {
            const assetBlob = await db.get('assets', meta.id)
            if (assetBlob) {
              if (
                assetBlob.size !== meta.size ||
                (await hashAssetBlob(meta.id, assetBlob)) !== meta.hash
              ) {
                throw new Error('sync-hash-mismatch')
              }
              slice = new Uint8Array(
                await assetBlob.slice(offset, offset + expectedLen).arrayBuffer(),
              )
            } else {
              const staged = await db.get('syncMediaBlobs', meta.id)
              if (!staged) throw new Error('sync-object-missing')
              if (
                staged.blob.size !== meta.size ||
                staged.hash !== meta.hash ||
                (await hashAssetBlob(`staged:${meta.id}`, staged.blob)) !== meta.hash
              ) {
                throw new Error('sync-hash-mismatch')
              }
              slice = new Uint8Array(
                await staged.blob.slice(offset, offset + expectedLen).arrayBuffer(),
              )
            }
          } else {
            const doc = await db.get('syncDocuments', meta.hash)
            let bytes: Uint8Array
            if (doc) {
              bytes = doc.data
            } else {
              const retired = (await db.getAll('retiredNotes')).find(
                (entry) => entry.document?.hash === meta.hash && entry.document.raw !== undefined,
              )
              if (!retired?.document?.raw) throw new Error('sync-object-missing')
              bytes = textEncoder.encode(retired.document.raw)
            }
            if (bytes.byteLength !== meta.size || (await sha256Hex(bytes)) !== meta.hash) {
              throw new Error('sync-hash-mismatch')
            }
            slice = bytes.subarray(offset, offset + expectedLen)
          }
          if (slice.byteLength !== expectedLen) throw new Error('sync-hash-mismatch')
          const chunkHash = await sha256Hex(slice)
          return { offset, data: encodeBase64(slice), chunkHash }
        }
        case 'objects/write': {
          const meta = parseObjectMeta(payload.object)
          const offset = Number(payload.offset)
          const expectedLen = expectedChunkLength(meta.size, offset)
          if (typeof payload.data !== 'string' || typeof payload.chunkHash !== 'string') {
            throw new Error('sync-invalid-object')
          }
          const raw = decodeBase64(payload.data)
          if (raw.byteLength !== expectedLen || (await sha256Hex(raw)) !== payload.chunkHash) {
            throw new Error('sync-hash-mismatch')
          }
          const key = objectStorageKey(meta)
          const tx = db.transaction(['syncState', 'syncChunks'], 'readwrite')
          try {
            const state = await tx.objectStore('syncState').get('main')
            if (!state) throw new Error('sync-not-enabled')
            await tx
              .objectStore('syncChunks')
              .put({ objectKey: key, offset, data: raw }, [key, offset])
            const keys = await tx
              .objectStore('syncChunks')
              .getAllKeys(IDBKeyRange.bound([key, 0], [key, Infinity]))
            await tx.done
            const received = keys
              .map(([, off]) => Math.floor(off / CHUNK_SIZE))
              .sort((a, b) => a - b)
            return { complete: false, received, chunkSize: CHUNK_SIZE }
          } catch (error) {
            await abort(tx)
            throw error
          }
        }
        case 'objects/finish': {
          const meta = parseObjectMeta(payload.object)
          const key = objectStorageKey(meta)
          if (meta.kind === 'media') {
            const existingAsset = await db.get('assets', meta.id)
            if (existingAsset) {
              const existingHash = await hashAssetBlob(meta.id, existingAsset)
              if (
                existingHash === meta.hash &&
                existingAsset.size === meta.size &&
                existingAsset.type === meta.mime
              ) {
                return { complete: true }
              }
              throw new Error('sync-object-conflict')
            }
            const staged = await db.get('syncMediaBlobs', meta.id)
            if (staged) {
              if (
                staged.hash === meta.hash &&
                staged.size === meta.size &&
                staged.mime === meta.mime
              ) {
                return { complete: true }
              }
              throw new Error('sync-object-conflict')
            }
          } else {
            const doc = await db.get('syncDocuments', meta.hash)
            if (doc && doc.size === meta.size) return { complete: true }
          }
          const totalChunks = chunkCountForSize(meta.size)
          const stagedChunks = (
            await db.getAll('syncChunks', IDBKeyRange.bound([key, 0], [key, Infinity]))
          ).sort((a, b) => a.offset - b.offset)
          if (stagedChunks.length !== totalChunks) throw new Error('sync-object-incomplete')
          const assembled = new Uint8Array(meta.size)
          for (let index = 0; index < totalChunks; index++) {
            const chunk = stagedChunks[index]!
            const expectedOffset = index * CHUNK_SIZE
            const expectedLen = expectedChunkLength(meta.size, expectedOffset)
            if (chunk.offset !== expectedOffset || chunk.data.byteLength !== expectedLen) {
              throw new Error('sync-object-incomplete')
            }
            assembled.set(chunk.data, expectedOffset)
          }
          if ((await sha256Hex(assembled)) !== meta.hash) throw new Error('sync-hash-mismatch')
          let blob: Blob | undefined
          if (meta.kind === 'media') {
            blob = new Blob([assembled], { type: meta.mime })
          } else {
            try {
              new TextDecoder('utf-8', { fatal: true }).decode(assembled)
            } catch {
              throw new Error('sync-invalid-object')
            }
          }
          let verifyConcurrentAsset: Blob | undefined
          const tx = db.transaction(
            ['syncState', 'assets', 'syncMediaBlobs', 'syncDocuments', 'syncChunks'],
            'readwrite',
          )
          try {
            const state = await tx.objectStore('syncState').get('main')
            if (!state) throw new Error('sync-not-enabled')
            if (meta.kind === 'media') {
              const concurrentAsset = await tx.objectStore('assets').get(meta.id)
              if (concurrentAsset) {
                if (concurrentAsset.size !== meta.size || concurrentAsset.type !== meta.mime) {
                  throw new Error('sync-object-conflict')
                }
                const cachedHash = assetHashCache.get(meta.id)
                if (
                  cachedHash &&
                  cachedHash.size === concurrentAsset.size &&
                  cachedHash.mime === concurrentAsset.type
                ) {
                  if (cachedHash.hash !== meta.hash) throw new Error('sync-object-conflict')
                } else {
                  verifyConcurrentAsset = concurrentAsset
                  await abort(tx)
                }
              }
              if (!verifyConcurrentAsset) {
                if (!concurrentAsset) {
                  const existingStaged = await tx.objectStore('syncMediaBlobs').get(meta.id)
                  if (existingStaged) {
                    if (
                      existingStaged.hash !== meta.hash ||
                      existingStaged.size !== meta.size ||
                      existingStaged.mime !== meta.mime
                    ) {
                      throw new Error('sync-object-conflict')
                    }
                  } else {
                    await tx.objectStore('syncMediaBlobs').put(
                      {
                        id: meta.id,
                        mime: meta.mime,
                        hash: meta.hash,
                        size: meta.size,
                        blob: blob!,
                      },
                      meta.id,
                    )
                  }
                }
                const chunksStore = tx.objectStore('syncChunks')
                for (const chunk of stagedChunks) await chunksStore.delete([key, chunk.offset])
                await tx.done
              }
            } else {
              await tx
                .objectStore('syncDocuments')
                .put({ hash: meta.hash, size: meta.size, data: assembled }, meta.hash)
              const chunksStore = tx.objectStore('syncChunks')
              for (const chunk of stagedChunks) await chunksStore.delete([key, chunk.offset])
              await tx.done
            }
          } catch (error) {
            await abort(tx)
            throw error
          }
          if (verifyConcurrentAsset) {
            const concurrentHash = await hashAssetBlob(meta.id, verifyConcurrentAsset)
            if (concurrentHash !== meta.hash) throw new Error('sync-object-conflict')
            const cleanup = db.transaction('syncChunks', 'readwrite')
            try {
              for (const chunk of stagedChunks) await cleanup.store.delete([key, chunk.offset])
              await cleanup.done
            } catch (error) {
              await abort(cleanup)
              throw error
            }
          }
          return { complete: true }
        }
        default:
          throw new Error('sync-invalid-method')
      }
    },
    async close() {
      const current = database
      database = undefined
      if (current) (await current).close()
    },
  }
}
