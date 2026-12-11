import { studySettings, studySettingsSchema } from './study-settings'
import { fsrsModelSchema, studyEventSchema, studyActivitySchema } from './study-data'
import {
  sourceConnectionSchema,
  sourceCandidateSchema,
  materialCollectionSchema,
} from './collection-data'
import { msg, LocalizedError } from '../i18n'
import { retiredNoteSchema, type RetiredNote } from '../desktop/retirement'
import {
  captureRetiredNote,
  retiredNoteIds,
  retiredSourceRisk,
  validateRetiredSources,
} from './retired-updates'
import { prepareRetiredDocument } from './retired-document'
import { parseOperationHistory, type OperationHistory } from './operation-history'
import { openDB, type DBSchema, type IDBPTransaction } from 'idb'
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
import { CHUNK_SIZE, decodeBase64, encodeBase64, sha256Hex } from '../browser/sync-crypto'
import {
  buildLocalEvent,
  chunkCountForSize,
  computeReceivedClock,
  diffRetiredNoteMaps,
  expectedChunkLength,
  isValidDeviceId,
  isValidUuid,
  objectStorageKey,
  parseObjectMeta,
  retiredNoteToSyncMap,
  splitBaselineChanges,
  validateAppliedClock,
  type SyncChunkRecord,
  type SyncDocumentRecord,
  type SyncMediaBlobRecord,
  type SyncObjectMeta,
  type SyncStateRecord,
  type SyncValueRecord,
} from '../browser/sync-journal'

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
export type BackupSummary = Omit<AutoBackup, 'library'> & { cards: number; notes: number }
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
interface Checkpoint extends BackupSummary {
  legacy?: boolean
}
interface RepeatyDB extends DBSchema {
  workspace: { key: string; value: { revision: number; library: unknown } }
  assets: { key: string; value: Blob }
  backups: { key: string; value: AutoBackup }
  meta: { key: string; value: Metadata }
  checkpoints: { key: string; value: Checkpoint }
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
type ReadTransaction = IDBPTransaction<RepeatyDB, typeof stores, 'readonly' | 'readwrite'>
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
const BACKUP_INTERVAL = 30 * 60_000
export const MAX_AUTO_BACKUPS = 10
const counts = (library: Library) =>
  Object.fromEntries(recordStores.map((key) => [key, library[key].length])) as Metadata['counts']
const newest = (a: BackupSummary, b: BackupSummary) =>
  b.createdAt.localeCompare(a.createdAt) || b.revision - a.revision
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
  const database = openDB<RepeatyDB>(name, 25, {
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
      } catch {
        // An async upgrade callback must abort explicitly on JavaScript errors too.
        await abort(tx)
      }
    },
    blocking() {
      void database.then((db) => db.close())
    },
    blocked() {
      onBlocked?.()
    },
  })
  let cached: Snapshot | undefined
  let maps = new Map<RecordStore, Map<string, { value: Entity; position: number }>>()
  const assetHashCache = new Map<string, { size: number; mime: string; hash: string }>()
  async function hashAssetBlob(id: string, blob: Blob): Promise<string> {
    const cachedHash = assetHashCache.get(id)
    if (cachedHash && cachedHash.size === blob.size && cachedHash.mime === blob.type) {
      return cachedHash.hash
    }
    const bytes = new Uint8Array(await blob.arrayBuffer())
    const hash = await sha256Hex(bytes)
    assetHashCache.set(id, { size: blob.size, mime: blob.type, hash })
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
    return snapshot
  }
  async function readSyncStatusInTx(tx: ReadTransaction) {
    const state = await tx.objectStore('syncState').get('main')
    if (!state) {
      return {
        groupId: null as string | null,
        clock: {} as SyncClock,
        pending: 0,
        receivedClock: {} as SyncClock,
      }
    }
    const events = await tx.objectStore('syncEvents').getAll()
    let pending = 0
    for (const event of events) {
      if (event.sequence > (state.clock[event.deviceId] ?? 0)) pending++
    }
    return {
      groupId: state.groupId,
      clock: { ...state.clock },
      pending,
      receivedClock: computeReceivedClock(events),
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
  async function abort(tx: Pick<Transaction, 'abort' | 'done'>) {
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
  async function prune(tx: Transaction) {
    const checkpoints = (await tx.objectStore('checkpoints').getAll()).sort(newest)
    const expired = checkpoints.slice(MAX_AUTO_BACKUPS)
    for (const entry of expired) {
      await tx.objectStore('checkpoints').delete(entry.id)
      if (entry.legacy) await tx.objectStore('backups').delete(entry.id)
    }
    const revisions = checkpoints
      .slice(0, MAX_AUTO_BACKUPS)
      .filter((entry) => !entry.legacy)
      .map((entry) => entry.revision)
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
    return expired.length > 0
  }
  async function checkpoint(
    tx: Transaction,
    meta: Metadata,
    reason: string,
    now: Date,
    force: boolean,
  ) {
    if (!meta.counts.notes && !meta.counts.sources && !force) return false
    const entries = await tx.objectStore('checkpoints').getAll()
    const latest = entries.sort(newest)[0]
    if (
      entries.some((entry) => entry.revision === meta.revision && !entry.legacy) ||
      (!force && latest && now.getTime() - new Date(latest.createdAt).getTime() < BACKUP_INTERVAL)
    )
      return false
    const entry: Checkpoint = {
      id: crypto.randomUUID(),
      createdAt: now.toISOString(),
      revision: meta.revision,
      reason,
      cards: meta.counts.cards,
      notes: meta.counts.notes,
    }
    await tx.objectStore('checkpoints').put(entry, entry.id)
    return prune(tx)
  }
  async function collectUnusedAssets(tx: Transaction) {
    const used = new Set(await tx.objectStore('media').getAllKeys())
    for (const entry of await tx.objectStore('retiredAssets').getAll())
      for (const id of entry.ids) used.add(id)
    for (const id of (await tx.objectStore('operationHistory').get('main'))?.mediaIds ?? [])
      used.add(id)
    for (const draft of await tx.objectStore('sourceDrafts').getAll()) used.add(draft.mediaId)
    // Only media changes and legacy snapshots can retain deleted blobs, not the entire study history.
    for (const change of await tx.objectStore('history').index('store').getAll('media'))
      if (change.before) used.add(change.id)
    for (const entry of await tx.objectStore('backups').getAll())
      for (const media of migrateLibrary(entry.library).media) used.add(media.id)
    for (const id of await tx.objectStore('assets').getAllKeys())
      if (!used.has(id)) await tx.objectStore('assets').delete(id)
  }
  async function migrate(tx: Transaction): Promise<Metadata> {
    const meta = await tx.objectStore('meta').get('main')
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
          reason: entry.reason,
          cards: normalized.cards.length,
          notes: normalized.notes.length,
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
      const tx = (await database).transaction(['meta', 'retiredNotes'], 'readonly')
      const [meta, value] = await Promise.all([
        tx.objectStore('meta').get('main'),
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
      const tx = (await database).transaction(
        ['meta', 'retiredNotes', 'retiredChanges', 'checkpoints'],
        'readonly',
      )
      const meta = await tx.objectStore('meta').get('main')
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
      const draft = await (await database).get('sourceDrafts', sourceId)
      return draft ? sourceDraftSchema.parse(draft) : undefined
    },
    async writeSourceDraft(input: SourceDraft) {
      const draft = sourceDraftSchema.parse(input)
      if (draft.scope !== `local:${name}`) throw changed()
      const tx = (await database).transaction(['sourceDrafts', 'sources'], 'readwrite')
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
      const tx = (await database).transaction('sourceDrafts', 'readwrite')
      if ((await tx.store.get(sourceId))?.id === id) await tx.store.delete(sourceId)
      await tx.done
    },
    scope: () => `local:${name}`,
    async readCardDrafts() {
      const tx = (await database).transaction('cardDrafts', 'readonly')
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
      const tx = (await database).transaction('cardDrafts', 'readwrite')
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
      const tx = (await database).transaction('cardDrafts', 'readwrite')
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
      await (await database).delete('cardDrafts', id)
    },
    async load(): Promise<Snapshot> {
      const db = await database
      const tx = db.transaction(stores, 'readwrite')
      try {
        const meta = await migrate(tx)
        const library = await readLibrary(tx)
        const history = await tx.objectStore('operationHistory').get('main')
        const operationHistory = history === undefined ? undefined : parseOperationHistory(history)
        await checkpoint(tx, meta, '自动备份', new Date(), false)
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
          async (id) => assets.get(id) ?? (await database).get('assets', id),
        )
      }
      const db = await database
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
          (await checkpoint(
            tx,
            current,
            options.reason ?? '自动备份',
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
        const syncChangeMap = new Map<string, SyncChange>()
        const recordSyncChange = (change: SyncChange) => {
          const key = `${change.store}\0${change.id}`
          const existing = syncChangeMap.get(key)
          if (existing) {
            if (sameSyncValue(existing.before, change.after) && change.after !== null) {
              syncChangeMap.delete(key)
            } else {
              syncChangeMap.set(key, {
                store: change.store,
                id: change.id,
                before: existing.before,
                after: change.after,
                ...(change.after !== null ? { position: change.position } : {}),
              })
            }
          } else {
            syncChangeMap.set(key, change)
          }
        }
        async function writeRetired(id: string, value: RetiredNote | undefined) {
          const table = tx.objectStore('retiredNotes'),
            before = await table.get(id)
          if (!before && !value) return
          if (captureLocalSync) {
            for (const change of diffRetiredNoteMaps(
              retiredNoteToSyncMap(before),
              retiredNoteToSyncMap(value),
            )) {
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
              const encoded = new TextEncoder().encode(value.document.raw)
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
        if (options.retired === undefined && retiredSourceRisk(previous, next))
          validateRetiredSources(previous, next, await tx.objectStore('retiredNotes').getAll())
        const retiredMedia = new Map<string, Library['media'][number]>()
        for (const entry of options.retired ?? [])
          for (const meta of entry.media) retiredMedia.set(meta.id, meta)
        if (syncApply) {
          const neededMedia = new Map<string, Library['media'][number]>()
          for (const meta of next.media) neededMedia.set(meta.id, meta)
          for (const meta of retiredMedia.values()) neededMedia.set(meta.id, meta)
          for (const [id, rawMeta] of Object.entries(syncApply.retiredMedia ?? {})) {
            const parsed = mediaSchema.parse(rawMeta)
            if (parsed.id === id) neededMedia.set(id, parsed)
          }
          for (const meta of neededMedia.values()) {
            if (await tx.objectStore('assets').getKey(meta.id)) continue
            const staged = await tx.objectStore('syncMediaBlobs').get(meta.id)
            if (staged && staged.mime === meta.type && staged.size === meta.size) {
              await tx.objectStore('assets').put(staged.blob, meta.id)
              assetHashCache.set(meta.id, {
                size: staged.size,
                mime: staged.mime,
                hash: staged.hash,
              })
            }
          }
        }
        for (const asset of options.assets ?? []) {
          const meta =
            next.media.find((entry) => entry.id === asset.meta.id) ??
            retiredMedia.get(asset.meta.id)
          if (!meta) continue
          if (meta.type !== asset.blob.type || meta.size !== asset.blob.size)
            throw new LocalizedError(msg('媒体内容与文件信息不一致。'))
          if (await tx.objectStore('assets').getKey(meta.id))
            throw new LocalizedError(msg('媒体 ID 冲突，未覆盖已有文件。'))
          await tx.objectStore('assets').put(asset.blob, meta.id)
        }
        for (const meta of retiredMedia.values()) {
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
                    recordSyncChange({
                      store: patch.store,
                      id: patch.id,
                      before: beforeJson,
                      after: beforeJson,
                      position: patch.positionOnly,
                    })
                  }
                } else if (patch.row) {
                  const beforeJson = beforeRow ? toSyncJson(beforeRow.value) : null
                  const afterJson = toSyncJson(patch.row.value)
                  if (
                    !beforeRow ||
                    !sameSyncValue(beforeJson, afterJson) ||
                    beforeRow.position !== patch.row.position
                  ) {
                    recordSyncChange({
                      store: patch.store,
                      id: patch.id,
                      before: beforeJson,
                      after: afterJson,
                      position: patch.row.position,
                    })
                  }
                } else if (beforeRow) {
                  recordSyncChange({
                    store: patch.store,
                    id: patch.id,
                    before: toSyncJson(beforeRow.value),
                    after: null,
                  })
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
            if (namespace !== 'settings' && !namespace.startsWith('plugin:')) {
              throw new Error('sync-invalid-data')
            }
            for (const [id, value] of Object.entries(entries)) {
              if (namespace === 'settings' && !id.startsWith('plugin:')) {
                throw new Error('sync-invalid-data')
              }
              if (value === null) {
                await tx.objectStore('syncValues').delete([namespace, id])
              } else {
                await tx.objectStore('syncValues').put({ namespace, id, value }, [namespace, id])
              }
            }
          }
          let nextClock = appliedNextClock
          if (syncApply.resolutions.length) {
            const { event, nextClock: afterResolution } = buildLocalEvent(
              activeSync.groupId,
              activeSync.deviceId,
              nextClock,
              syncApply.resolutions,
            )
            await tx.objectStore('syncEvents').put(event, event.id)
            nextClock = afterResolution
          }
          await tx.objectStore('syncState').put({ ...activeSync, clock: nextClock }, 'main')
        } else if (captureLocalSync && activeSync && syncChangeMap.size > 0) {
          const orderedChanges = [...syncChangeMap.values()].sort(
            (a, b) =>
              (a.store < b.store ? -1 : a.store > b.store ? 1 : 0) ||
              (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
          )
          const { event, nextClock } = buildLocalEvent(
            activeSync.groupId,
            activeSync.deviceId,
            activeSync.clock,
            orderedChanges,
          )
          await tx.objectStore('syncEvents').put(event, event.id)
          await tx.objectStore('syncState').put({ ...activeSync, clock: nextClock }, 'main')
        }
        await tx.objectStore('meta').put({ revision, counts: counts(next) }, 'main')
        if (operationHistory !== undefined)
          await tx.objectStore('operationHistory').put(operationHistory, 'main')
        if (
          expired ||
          options.retired !== undefined ||
          patches.some((patch) => patch.store === 'media')
        )
          await collectUnusedAssets(tx)
        await tx.done
        return remember({ revision, library: next, operationHistory }, patches)
      } catch (error) {
        await abort(tx)
        throw error
      }
    },
    async getAttempt(id: string, expectedRevision = cached?.revision, signal?: AbortSignal) {
      signal?.throwIfAborted()
      const tx = (await database).transaction(['meta', 'attempts'], 'readonly')
      const [meta, row] = await Promise.all([
        tx.objectStore('meta').get('main'),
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
      const tx = (await database).transaction(['meta', 'attempts'], 'readonly')
      const [meta, rows] = await Promise.all([
        tx.objectStore('meta').get('main'),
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
      const db = await database,
        tx = db.transaction(stores, 'readwrite')
      try {
        const meta = await migrate(tx)
        if (await checkpoint(tx, meta, force ? '手动快照' : '自动备份', now, force))
          await collectUnusedAssets(tx)
        await tx.done
      } catch (error) {
        await abort(tx)
        throw error
      }
    },
    async listBackups(): Promise<BackupSummary[]> {
      return (await (await database).getAll('checkpoints'))
        .sort(newest)
        .map(({ legacy: _legacy, ...entry }) => entry)
    },
    async getBackup(id: string): Promise<Library> {
      const db = await database
      const tx = db.transaction(stores, 'readwrite')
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
      const db = await database
      const tx = db.transaction(['decks', 'notes', 'cards', 'studySettings'], 'readonly')
      const decks = (await tx.objectStore('decks').getAll()).map(
        (row) => row.value,
      ) as Library['decks']
      const settings = studySettings({
        studySettings: (await tx.objectStore('studySettings').getAll()).map(
          (row) => row.value,
        ) as Library['studySettings'],
      })
      const matches = compileSearch(decks, filter, now, settings)
      const result: CardPage = { cards: [], total: 0, eligible: 0, studyIds: [] }
      const notes = new Map<string, Library['notes'][number]>()
      const source = filter.deckId
        ? tx.objectStore('cards').index('deckId')
        : tx.objectStore('cards').index('position')
      let cursor = await source.openCursor(
        filter.deckId
          ? IDBKeyRange.bound([filter.deckId, 0], [filter.deckId, Infinity])
          : undefined,
      )
      const offset = (Math.max(1, page) - 1) * 50
      const simple = !filter.query.trim() && filter.state === 'all' && !includeStudy
      if (simple) {
        result.total = await source.count(
          filter.deckId
            ? IDBKeyRange.bound([filter.deckId, 0], [filter.deckId, Infinity])
            : undefined,
        )
        if (cursor && offset) cursor = await cursor.advance(offset)
      }
      while (cursor && !signal?.aborted) {
        const card = cursor.value.value as Library['cards'][number]
        let note = notes.get(card.noteId)
        if (!note) {
          note = (await tx.objectStore('notes').get(card.noteId))!.value as Library['notes'][number]
          notes.set(note.id, note)
        }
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
        cursor = await cursor.continue()
      }
      await tx.done
      signal?.throwIfAborted()
      return result
    },
    async getMedia(id: string) {
      return (await database).get('assets', id)
    },
    async readSyncConfig<T = unknown>(key: string): Promise<T | undefined> {
      return (await (await database).get('syncConfig', key)) as T | undefined
    },
    async writeSyncConfig(key: string, value: unknown): Promise<void> {
      await (await database).put('syncConfig', value, key)
    },
    async deleteSyncConfig(key: string): Promise<void> {
      await (await database).delete('syncConfig', key)
    },
    async ensureSyncIdentity(generate: () => string): Promise<string> {
      const db = await database
      const tx = db.transaction('syncConfig', 'readwrite')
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
    },
    async syncRequest(method: string, payload: Record<string, unknown> = {}): Promise<unknown> {
      const db = await database
      switch (method) {
        case 'journal/status': {
          const tx = db.transaction(stores, 'readonly')
          const result = await readSyncStatusInTx(tx)
          await tx.done
          return result
        }
        case 'start': {
          const groupId = String(payload.groupId ?? '')
          const deviceId = String(payload.deviceId ?? '')
          if (!isValidUuid(groupId) || !isValidDeviceId(deviceId)) {
            throw new Error('sync-invalid-data')
          }
          const tx = db.transaction(stores, 'readwrite')
          try {
            await migrate(tx)
            const existing = await tx.objectStore('syncState').get('main')
            if (existing) {
              if (existing.groupId !== groupId) throw new Error('sync-already-grouped')
              const status = await readSyncStatusInTx(tx)
              await tx.done
              return status
            }
            const snap = await buildSyncSnapshotInTx(tx)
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
                const encoded = new TextEncoder().encode(retiredNote.document.raw)
                await tx
                  .objectStore('syncDocuments')
                  .put(
                    { hash: retiredNote.document.hash, size: encoded.byteLength, data: encoded },
                    retiredNote.document.hash,
                  )
              }
            }
            for (const batch of splitBaselineChanges(baseline)) {
              const { event, nextClock } = buildLocalEvent(groupId, deviceId, clock, batch)
              await tx.objectStore('syncEvents').put(event, event.id)
              clock = nextClock
            }
            await tx.objectStore('syncState').put({ groupId, deviceId, clock }, 'main')
            const status = await readSyncStatusInTx(tx)
            await tx.done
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
          const encoder = new TextEncoder()
          for (const event of events) {
            if (selected.length >= limit) break
            const size = encoder.encode(JSON.stringify(event)).byteLength
            if (bytes + size > 48 * 1024 * 1024 && selected.length > 0) break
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
          if (new TextEncoder().encode(JSON.stringify(rawEvents)).byteLength > 64 * 1024 * 1024) {
            throw new Error('sync-event-limit')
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
            const all = await tx.objectStore('syncEvents').getAll()
            await tx.done
            return { receivedClock: computeReceivedClock(all) }
          } catch (error) {
            await abort(tx as unknown as Transaction)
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
            const chunks = (await db.getAll('syncChunks'))
              .filter((chunk) => chunk.objectKey === key)
              .map((chunk) => Math.floor(chunk.offset / CHUNK_SIZE))
              .sort((a, b) => a - b)
            return { complete: false, received: chunks, chunkSize: CHUNK_SIZE }
          }
          // Full local object inventory
          const mediaRows = await db.getAll('media')
          const retiredNotes = await db.getAll('retiredNotes')
          const stagedMedia = await db.getAll('syncMediaBlobs')
          const stagedDocs = await db.getAll('syncDocuments')
          const objects = new Map<string, SyncObjectMeta>()

          const mediaMetas = new Map<string, Library['media'][number]>()
          for (const row of mediaRows) {
            const meta = row.value as Library['media'][number]
            mediaMetas.set(meta.id, meta)
          }
          for (const retired of retiredNotes) {
            for (const meta of retired.media) mediaMetas.set(meta.id, meta)
            if (retired.document?.raw !== undefined) {
              const bytes = new TextEncoder().encode(retired.document.raw)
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
          let bytes: Uint8Array | undefined
          if (meta.kind === 'media') {
            const blob =
              (await db.get('assets', meta.id)) ?? (await db.get('syncMediaBlobs', meta.id))?.blob
            if (!blob) throw new Error('sync-object-missing')
            bytes = new Uint8Array(await blob.arrayBuffer())
          } else {
            const doc = await db.get('syncDocuments', meta.hash)
            if (doc) {
              bytes = doc.data
            } else {
              const retired = (await db.getAll('retiredNotes')).find(
                (entry) => entry.document?.hash === meta.hash && entry.document.raw !== undefined,
              )
              if (!retired?.document?.raw) throw new Error('sync-object-missing')
              bytes = new TextEncoder().encode(retired.document.raw)
            }
          }
          if (bytes.byteLength !== meta.size || (await sha256Hex(bytes)) !== meta.hash) {
            throw new Error('sync-hash-mismatch')
          }
          const slice = bytes.subarray(offset, offset + expectedLen)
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
          const state = await tx.objectStore('syncState').get('main')
          if (!state) {
            tx.abort()
            await tx.done.catch(() => {})
            throw new Error('sync-not-enabled')
          }
          await tx
            .objectStore('syncChunks')
            .put({ objectKey: key, offset, data: raw }, [key, offset])
          const allChunks = await tx.objectStore('syncChunks').getAll()
          await tx.done
          const received = allChunks
            .filter((chunk) => chunk.objectKey === key)
            .map((chunk) => Math.floor(chunk.offset / CHUNK_SIZE))
            .sort((a, b) => a - b)
          return { complete: false, received, chunkSize: CHUNK_SIZE }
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
          const stagedChunks = (await db.getAll('syncChunks'))
            .filter((chunk) => chunk.objectKey === key)
            .sort((a, b) => a.offset - b.offset)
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
          const tx = db.transaction(
            ['syncState', 'syncMediaBlobs', 'syncDocuments', 'syncChunks'],
            'readwrite',
          )
          const state = await tx.objectStore('syncState').get('main')
          if (!state) {
            tx.abort()
            await tx.done.catch(() => {})
            throw new Error('sync-not-enabled')
          }
          if (meta.kind === 'media') {
            const existingStaged = await tx.objectStore('syncMediaBlobs').get(meta.id)
            if (existingStaged) {
              if (
                existingStaged.hash !== meta.hash ||
                existingStaged.size !== meta.size ||
                existingStaged.mime !== meta.mime
              ) {
                tx.abort()
                await tx.done.catch(() => {})
                throw new Error('sync-object-conflict')
              }
            } else {
              await tx
                .objectStore('syncMediaBlobs')
                .put(
                  { id: meta.id, mime: meta.mime, hash: meta.hash, size: meta.size, blob: blob! },
                  meta.id,
                )
            }
          } else {
            await tx
              .objectStore('syncDocuments')
              .put({ hash: meta.hash, size: meta.size, data: assembled }, meta.hash)
          }
          const chunksStore = tx.objectStore('syncChunks')
          for (const chunk of stagedChunks) await chunksStore.delete([key, chunk.offset])
          await tx.done
          return { complete: true }
        }
        default:
          throw new Error('sync-invalid-method')
      }
    },
    async close() {
      ;(await database).close()
    },
  }
}
