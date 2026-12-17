import 'fake-indexeddb/auto'
import { openDB } from 'idb'
import { describe, expect, it } from 'vitest'
import { exportBackup, parseBackup, rekeyBackup } from './backups'
import { librarySchema, removeNotes, saveNote, type MediaUpload } from './model'
import { prepareMedia } from './media'
import { fixture, input, legacyFixture, now } from './test-fixtures'
import { reviewCard, undoReview } from './scheduler'
import { createRepository, MAX_AUTO_BACKUPS } from './storage'
import { CHUNK_SIZE, encodeBase64, sha256Hex } from '../browser/sync-crypto'
import type { SyncEvent, SyncSnapshot } from '../sync/protocol'
import { noteLifecycle } from './retirement'

function image(): MediaUpload {
  return prepareMedia(new File(['png-data'], 'picture.png', { type: 'image/png' }))
}
function mediaFixture() {
  const asset = image()
  const library = fixture()
  library.media.push(asset.meta)
  library.notes[0]!.frontMedia = [asset.meta.id]
  return { library, asset }
}
function repository() {
  return createRepository(`repeaty-test-${crypto.randomUUID()}`)
}

describe('portable backups', () => {
  it('round-trips notes, scheduling, undo history and media bytes', async () => {
    const { library, asset } = mediaFixture()
    const reviewed = reviewCard(library, library.cards[0]!.id, 1, now)
    const text = await exportBackup(reviewed, async () => asset.blob)
    const restored = parseBackup(text)
    expect(restored.library).toEqual(reviewed)
    expect(await restored.assets[0]!.blob.text()).toBe('png-data')
    expect(undoReview(restored.library)).toEqual(library)
    const rekeyed = rekeyBackup(restored)
    expect(rekeyed.assets[0]!.meta.id).not.toBe(asset.meta.id)
    expect(rekeyed.library.notes[0]!.frontMedia).toEqual([rekeyed.assets[0]!.meta.id])
  })
  it('loads old JSON with no media and rejects an unsupported version', () => {
    expect(parseBackup(JSON.stringify(legacyFixture())).library.cards[0]!.id).toBe('old-card')
    expect(() => parseBackup(JSON.stringify({ ...legacyFixture(), version: 99 }))).toThrow(
      '备份格式不正确',
    )
    expect(() => parseBackup('{broken')).toThrow('有效的 JSON')
  })
  it('refuses incomplete or corrupted media packages instead of silently dropping attachments', async () => {
    const { library, asset } = mediaFixture()
    await expect(exportBackup(library, async () => undefined)).rejects.toThrow('缺失或损坏')
    const raw = JSON.parse(await exportBackup(library, async () => asset.blob))
    const missing = { ...raw, assets: [] }
    expect(() => parseBackup(JSON.stringify(missing))).toThrow('媒体数量不匹配')
    raw.assets[0].data = btoa('wrong-size')
    expect(() => parseBackup(JSON.stringify(raw))).toThrow('媒体大小不匹配')
    expect(() => parseBackup(JSON.stringify(library))).toThrow('完整备份缺少媒体')
  })
  it('rejects invalid references, schedule dates and duplicate generated cards', () => {
    const library = fixture()
    expect(() => parseBackup(JSON.stringify({ ...library, decks: [] }))).toThrow()
    expect(() =>
      parseBackup(JSON.stringify({ ...library, cards: [...library.cards, library.cards[0]] })),
    ).toThrow()
    library.cards[0]!.schedule.due = 'invalid'
    expect(librarySchema.safeParse(library).success).toBe(false)
  })
  it('accepts only bounded image/audio files', () => {
    expect(() =>
      prepareMedia(new File(['<script>'], 'page.svg', { type: 'image/svg+xml' })),
    ).toThrow('支持')
    expect(() => prepareMedia(new File([], 'empty.png', { type: 'image/png' }))).toThrow('10 MB')
    expect(prepareMedia(new File(['audio'], 'sound.mp3', { type: 'audio/mpeg' })).meta.type).toBe(
      'audio/mpeg',
    )
  })
})

describe('IndexedDB transactions and automatic snapshots', () => {
  it('upgrades a v2 database and its snapshots without losing media or allowing an older writer', async () => {
    const name = `repeaty-v2-${crypto.randomUUID()}`
    const { library, asset } = mediaFixture()
    const legacy = JSON.parse(JSON.stringify(library))
    legacy.version = 2
    delete legacy.savedSearches
    delete legacy.notes[0].format
    const old = await openDB(name, 2, {
      upgrade(db) {
        for (const store of ['workspace', 'assets', 'backups']) db.createObjectStore(store)
      },
    })
    await old.put('workspace', { revision: 5, library: legacy }, 'main')
    await old.put('assets', asset.blob, asset.meta.id)
    await old.put(
      'backups',
      {
        id: 'old-snapshot',
        revision: 4,
        library: legacy,
        createdAt: now.toISOString(),
        reason: 'old',
      },
      'old-snapshot',
    )
    old.close()
    const repo = createRepository(name)
    const loaded = await repo.load()
    expect(loaded.revision).toBe(6)
    expect(loaded.library.version).toBe(19)
    expect(loaded.library.notes[0]!.format).toBe('plain')
    expect(await (await repo.getMedia(asset.meta.id))!.text()).toBe('png-data')
    expect((await repo.getBackup('old-snapshot')).version).toBe(19)
    await expect(openDB(name, 2)).rejects.toMatchObject({ name: 'VersionError' })
    expect((await repo.load()).revision).toBe(6)
    await repo.close()
  })
  it('atomically migrates a version 1 database and checkpoints its data', async () => {
    const name = `repeaty-migrate-${crypto.randomUUID()}`
    const old = await openDB(name, 1, {
      upgrade(db) {
        db.createObjectStore('workspace')
      },
    })
    await old.put('workspace', { revision: 7, library: legacyFixture() }, 'main')
    old.close()
    const repo = createRepository(name)
    const loaded = await repo.load()
    expect(loaded.revision).toBe(8)
    expect(loaded.library.cards[0]!.id).toBe('old-card')
    expect((await repo.listBackups())[0]).toMatchObject({ reason: '升级前快照', cards: 1 })
    expect((await repo.load()).revision).toBe(8)
    await repo.close()
  })
  it('survives reopening and rejects stale writes without overwriting data', async () => {
    const name = `repeaty-conflict-${crypto.randomUUID()}`
    const first = createRepository(name),
      second = createRepository(name)
    const library = fixture()
    await first.save(library, 0)
    expect((await second.load()).library).toEqual(library)
    await expect(
      second.save(removeNotes(library, new Set([library.notes[0]!.id])), 0),
    ).rejects.toThrow('另一个标签页')
    expect((await first.load()).library).toEqual(library)
    await first.close()
    await second.close()
    const reopened = createRepository(name)
    expect((await reopened.load()).library.cards).toHaveLength(1)
    await reopened.close()
  })
  it('preserves deleted media for snapshots and can restore the full note', async () => {
    const repo = repository()
    const { library, asset } = mediaFixture()
    await repo.save(library, 0, { assets: [asset] })
    await repo.save(removeNotes(library, new Set([library.notes[0]!.id])), 1, {
      reason: '删除笔记前',
      now,
    })
    expect(await (await repo.getMedia(asset.meta.id))!.text()).toBe('png-data')
    const snapshot = (await repo.listBackups())[0]!
    const restored = await repo.getBackup(snapshot.id)
    await repo.save(restored, 2, { reason: '恢复快照前' })
    expect((await repo.load()).library.notes[0]!.frontMedia).toEqual([asset.meta.id])
    await repo.close()
  })
  it('rolls back a failed media save, including the provisional snapshot', async () => {
    const repo = repository()
    const original = fixture()
    await repo.save(original, 0)
    const { asset } = mediaFixture()
    const invalid = saveNote(
      { ...original, media: [asset.meta] },
      { ...input, frontMedia: [asset.meta.id] },
      original.notes[0]!.id,
    )
    await expect(repo.save(invalid, 1, { reason: '编辑前' })).rejects.toThrow('媒体')
    expect(await repo.listBackups()).toHaveLength(0)
    expect((await repo.load()).library).toEqual(original)
    await repo.close()
  })
  it('does not let restored external media overwrite media referenced by old snapshots', async () => {
    const repo = repository()
    const { library, asset } = mediaFixture()
    await repo.save(library, 0, { assets: [asset] })
    const imported = rekeyBackup(parseBackup(await exportBackup(library, async () => asset.blob)))
    await repo.save(imported.library, 1, { assets: imported.assets, reason: '恢复备份前' })
    expect(await repo.getMedia(asset.meta.id)).toBeDefined()
    expect(await repo.getMedia(imported.assets[0]!.meta.id)).toBeDefined()
    await repo.close()
  })
  it('rotates snapshots, keeps unchanged revisions once and collects unreferenced media', async () => {
    const repo = repository()
    const { library, asset } = mediaFixture()
    await repo.save(library, 0, { assets: [asset] })
    let next = removeNotes(library, new Set([library.notes[0]!.id]))
    for (let revision = 1; revision <= 24; revision++) {
      next = { ...next, decks: [{ ...next.decks[0]!, name: `v${revision}` }] }
      await repo.save(next, revision, {
        reason: '修改前',
        now: new Date(now.getTime() + revision * 60000),
      })
    }
    expect(await repo.listBackups()).toHaveLength(MAX_AUTO_BACKUPS)
    expect(await repo.getMedia(asset.meta.id)).toBeUndefined()
    await repo.backupNow(true, new Date(now.getTime() + 30 * 60000))
    const first = await repo.listBackups()
    await repo.backupNow(true, new Date(now.getTime() + 31 * 60000))
    expect(await repo.listBackups()).toEqual(first)
    await repo.close()
  })
  it('creates automatic snapshots at thirty-minute intervals when data changes', async () => {
    const repo = repository()
    const library = fixture()
    await repo.save(library, 0)
    await repo.backupNow(false, now)
    await repo.save({ ...library, decks: [{ ...library.decks[0]!, name: 'changed' }] }, 1, {
      now: new Date(now.getTime() + 60000),
    })
    await repo.backupNow(false, new Date(now.getTime() + 29 * 60000))
    expect(await repo.listBackups()).toHaveLength(1)
    await repo.backupNow(false, new Date(now.getTime() + 30 * 60000))
    expect(await repo.listBackups()).toHaveLength(2)
    await repo.close()
  })
  it('supports full snapshot lifecycle, accurate reverse-delta freedBytes, policy, diff, export and retired purge', async () => {
    const repo = repository()
    const base = fixture()
    await repo.save(base, 0, { now })
    const cp1 = await repo.createCheckpoint(
      { label: 'Milestone 1', note: 'Pinned note', pinned: true },
      now,
    )
    expect(cp1.created).toBe(true)
    expect(cp1.checkpoint).toMatchObject({
      kind: 'manual',
      label: 'Milestone 1',
      note: 'Pinned note',
      pinned: true,
      notes: 1,
      cards: 1,
      sources: 0,
    })
    // Same revision returns created: false truthfully.
    const dup = await repo.createCheckpoint({ label: 'Ignore me', pinned: false }, now)
    expect(dup.created).toBe(false)
    expect(dup.checkpoint.id).toBe(cp1.checkpoint.id)
    expect(dup.checkpoint.label).toBe('Milestone 1')

    // Rev 2: add a second note with big payload.
    const rev2Lib = saveNote(
      base,
      { ...input, front: 'Second', back: 'B'.repeat(2000) },
      undefined,
      false,
      now,
    )
    await repo.save(rev2Lib, 1, { reason: '添加笔记前', now: new Date(now.getTime() + 60_000) })
    // Rev 3: modify first note and delete second note.
    const secondId = rev2Lib.notes[1]!.id
    const rev3Lib = saveNote(
      removeNotes(rev2Lib, new Set([secondId])),
      { ...input, front: 'First edited', back: 'C'.repeat(2500) },
      base.notes[0]!.id,
      false,
      now,
    )
    await repo.save(rev3Lib, 2, { reason: '编辑笔记前', now: new Date(now.getTime() + 120_000) })
    const cp3 = await repo.createCheckpoint(
      { label: 'Latest', pinned: false },
      new Date(now.getTime() + 180_000),
    )
    expect(cp3.created).toBe(true)

    const listed = await repo.listCheckpoints()
    expect(listed.totalHistoryBytes).toBeGreaterThan(2000)
    const oldest = listed.checkpoints.find((c) => c.id === cp1.checkpoint.id)!
    const middle = listed.checkpoints.find((c) => c.revision === 2)!
    expect(oldest.estimatedPinnedBytes).toBeGreaterThan(0)
    expect(middle.estimatedPinnedBytes).toBe(0)

    // Diff rev 2 vs current rev 3: 1 modified, 1 removed.
    const diff = await repo.diffCheckpoint(middle.id, 0, 10)
    expect(diff.snapshotCounts.notes).toBe(2)
    expect(diff.currentCounts.notes).toBe(1)
    expect(diff.modifiedNotes).toHaveLength(1)
    expect(diff.removedNotes).toHaveLength(1)
    expect(diff.totalChanged).toBe(2)

    // Export rev 2 without mutating live library.
    const exported = await repo.exportCheckpoint(middle.id)
    expect(exported.checkpoint.id).toBe(middle.id)
    expect(exported.library.notes).toHaveLength(2)
    expect((await repo.load()).library.notes).toHaveLength(1)

    // Deleting middle unpinned operation checkpoint frees ~0 history bytes (row only).
    const dryPrune = await repo.pruneCheckpoints(
      { unpinnedOperations: true },
      true,
      new Date(now.getTime() + 180_000),
    )
    expect(dryPrune.ids).toEqual([middle.id])
    expect(dryPrune.freedBytes).toBeLessThan(500)
    const realPrune = await repo.pruneCheckpoints(
      { unpinnedOperations: true },
      false,
      new Date(now.getTime() + 180_000),
    )
    expect(realPrune.freedBytes).toBe(dryPrune.freedBytes)

    // Update & delete oldest pinned checkpoint -> frees all history bytes!
    const updated = await repo.updateCheckpoint({
      id: cp1.checkpoint.id,
      label: 'Updated',
      note: null,
      pinned: false,
    })
    expect(updated.label).toBe('Updated')
    expect(updated.note).toBeNull()
    expect(updated.pinned).toBe(false)
    const del = await repo.deleteCheckpoints([cp1.checkpoint.id])
    expect(del.deleted).toBe(1)
    expect(del.freedBytes).toBeGreaterThanOrEqual(listed.totalHistoryBytes)
    expect((await repo.listCheckpoints()).totalHistoryBytes).toBe(0)

    // Policy persists across calls.
    const savedPolicy = await repo.setCheckpointPolicy({
      scheduledIntervalMinutes: 0,
      keepOperationCount: 15,
      keepOperationDays: 10,
      keepScheduledHourlyHours: 12,
      keepScheduledDailyDays: 3,
    })
    expect(await repo.getCheckpointPolicy()).toEqual(savedPolicy)

    // Storage breakdown & retired purge.
    const latestSnap = await repo.load()
    await repo.save(latestSnap.library, latestSnap.revision, {
      skipCheckpoint: true,
      retired: [
        {
          revision: 0,
          note: rev2Lib.notes[1]!,
          document: null,
          cards: [rev2Lib.cards[1]!],
          reviews: [],
          practices: [],
          attempts: [],
          media: [],
        },
      ],
    })
    const breakdownBefore = await repo.getStorageBreakdown()
    expect(breakdownBefore.dbBytes).toBeGreaterThan(0)
    expect(breakdownBefore.retiredBytes).toBeGreaterThan(0)
    const purged = await repo.purgeRetiredNotes([secondId])
    expect(purged.purged).toBe(1)
    expect(purged.freedBytes).toBeGreaterThan(0)
    expect((await repo.getStorageBreakdown()).retiredBytes).toBe(0)
    await repo.close()
  })
})

it('writes only a graded card and new review, and reconstructs the earlier checkpoint', async () => {
  const name = `repeaty-delta-${crypto.randomUUID()}`
  const repo = createRepository(name)
  const first = await repo.save(fixture(), 0)
  const graded = reviewCard(first.library, first.library.cards[0]!.id, 3, now)
  await repo.save(graded, 1, { now })
  const db = await openDB(name)
  expect(await db.get('workspace', 'main')).toBeUndefined()
  expect(await db.count('cards')).toBe(1)
  expect(await db.count('reviews')).toBe(1)
  expect((await db.getAll('history')).map((row) => row.store).sort()).toEqual(['cards', 'reviews'])
  const checkpoints = await db.getAll('checkpoints')
  expect(checkpoints).toHaveLength(1)
  expect(checkpoints[0]).not.toHaveProperty('library')
  expect(await repo.getBackup(checkpoints[0].id)).toEqual(first.library)
  db.close()
  await repo.close()
})

it('rejects an invalid practice reference on the incremental grading path', async () => {
  const repo = repository()
  const original = await repo.save(fixture(), 0)
  const graded = reviewCard(original.library, original.library.cards[0]!.id, 3, now)
  graded.reviews[0]!.practiceId = 'missing-practice'
  await expect(repo.save(graded, original.revision)).rejects.toThrow('missing practice')
  await expect(
    repo.save(
      {
        ...original.library,
        attempts: [
          {
            id: 'orphan-attempt',
            practiceId: 'missing-practice',
            code: 'return 0',
            language: 'python3',
            status: 'unknown',
            elapsedMs: 1000,
            submittedAt: now.toISOString(),
            updatedAt: now.toISOString(),
          },
        ],
      },
      original.revision,
    ),
  ).rejects.toThrow('提交对应的练习不存在')
  expect((await repo.load()).library).toEqual(original.library)
  await repo.close()
})

it('leaves legacy data intact if migration fails validation', async () => {
  const name = `repeaty-failed-migration-${crypto.randomUUID()}`
  const db = await openDB(name, 3, {
    upgrade(db) {
      db.createObjectStore('workspace')
    },
  })
  const corrupt = { revision: 8, library: { ...fixture(), decks: [] } }
  await db.put('workspace', corrupt, 'main')
  db.close()
  const repo = createRepository(name)
  await expect(repo.load()).rejects.toThrow()
  const inspect = await openDB(name)
  expect(await inspect.get('workspace', 'main')).toEqual(corrupt)
  expect(await inspect.get('meta', 'main')).toBeUndefined()
  inspect.close()
  await repo.close()
})

it('queries bounded pages in stable order and retains advanced search semantics', async () => {
  const repo = repository()
  let library = fixture()
  for (let i = 0; i < 110; i++)
    library = saveNote(
      library,
      { ...input, front: `Question ${i}`, tags: i % 2 ? ['odd'] : ['even'] },
      undefined,
      false,
      now,
    )
  await repo.save(library, 0)
  const filter = { query: '', state: 'all' as const, deckId: 'deck' }
  const second = await repo.queryCards(filter, 2, now, false)
  expect(second.total).toBe(111)
  expect(second.cards.map((card) => card.id)).toEqual(
    library.cards.slice(50, 100).map((card) => card.id),
  )
  const last = await repo.queryCards(filter, 3, now, false)
  expect(last.cards).toHaveLength(11)
  const odd = await repo.queryCards({ ...filter, query: 'tag:odd type:basic' }, 1, now)
  expect(odd.total).toBe(55)
  expect(odd.cards).toHaveLength(50)
  expect(odd.eligible).toBe(55)
  expect(odd.studyIds).toHaveLength(55)
  await expect(repo.queryCards({ ...filter, query: 'is:unknown' })).rejects.toThrow('is 支持')
  const controller = new AbortController()
  const canceled = repo.queryCards(filter, 1, now, true, controller.signal)
  queueMicrotask(() => controller.abort())
  await expect(canceled).rejects.toMatchObject({ name: 'AbortError' })
  expect((await repo.queryCards(filter, 1, now, false)).total).toBe(111)
  await repo.close()
})

it('keeps full submission bodies when a compacted history entry shifts position', async () => {
  const repo = createRepository(`repeaty-compact-${crypto.randomUUID()}`, undefined, {
    compactHistory: true,
  })
  let library = fixture()
  library.practices.push({
    id: 'practice-a',
    cardId: library.cards[0]!.id,
    contentRevision: 'sha',
    question: {
      front: 'Problem',
      back: '',
      format: 'plain',
      plugin: { id: 'leetcode', version: 1, data: { slug: 'a' } },
    },
    startedAt: now.toISOString(),
  })
  const attempt = (id: string, practiceId: string, code: string) => ({
    id,
    practiceId,
    submittedAt: now.toISOString(),
    updatedAt: now.toISOString(),
    language: 'python3',
    code,
    elapsedMs: 1,
    status: 'submitting' as const,
  })
  let snapshot = await repo.save(
    {
      ...library,
      attempts: [attempt('attempt-a', 'practice-a', 'code-a')],
    },
    0,
  )
  const moved = snapshot.library.cards[0]!
  const secondNote = { ...snapshot.library.notes[0]!, id: 'note-b', front: 'Second' }
  const secondCard = { ...moved, id: 'card-b', noteId: 'note-b' }
  snapshot = await repo.save(
    {
      ...snapshot.library,
      notes: [...snapshot.library.notes, secondNote],
      cards: [...snapshot.library.cards, secondCard],
      practices: [
        ...snapshot.library.practices,
        { ...snapshot.library.practices[0]!, id: 'practice-b', cardId: 'card-b' },
      ],
      attempts: [...snapshot.library.attempts, attempt('attempt-b', 'practice-b', 'code-b')],
    },
    snapshot.revision,
  )
  // Deleting the first note removes attempt-a and moves attempt-b to position zero.
  snapshot = await repo.save(
    removeNotes(snapshot.library, new Set([snapshot.library.notes[0]!.id])),
    snapshot.revision,
  )
  const complete = await repo.completeLibrary()
  expect(complete.attempts).toEqual([expect.objectContaining({ id: 'attempt-b', code: 'code-b' })])
  await repo.close()
})

it.each([4, 5, 18])(
  'upgrades an existing normalized v%s database without changing records',
  async (seedVersion) => {
    const name = `repeaty-v4-${crypto.randomUUID()}`
    const { library, asset } = mediaFixture()
    const kinds = ['decks', 'notes', 'cards', 'reviews', 'media', 'savedSearches'] as const
    const db = await openDB(name, seedVersion, {
      upgrade(db) {
        for (const name of ['workspace', 'assets', 'backups', 'meta', 'checkpoints'])
          db.createObjectStore(name)
        for (const name of kinds) {
          const store = db.createObjectStore(name)
          store.createIndex('position', 'position')
          store.createIndex('deckId', ['deckId', 'position'])
        }
        const history = db.createObjectStore('history')
        history.createIndex('revision', 'revision')
        history.createIndex('store', 'store')
      },
    })
    const tx = db.transaction([...kinds, 'meta', 'assets'], 'readwrite')
    for (const kind of kinds) {
      for (const [position, value] of library[kind].entries()) {
        await tx
          .objectStore(kind)
          .put(
            { id: value.id, value, position, deckId: kind === 'cards' ? 'deck' : undefined },
            value.id,
          )
      }
    }
    await tx.objectStore('meta').put(
      {
        revision: 7,
        counts: Object.fromEntries(kinds.map((kind) => [kind, library[kind].length])),
      },
      'main',
    )
    await tx.objectStore('assets').put(asset.blob, asset.meta.id)
    await tx.done
    db.close()
    const repo = createRepository(name)
    expect(await repo.load()).toEqual({ revision: 7, library })
    expect((await repo.load()).library.materialFolders).toEqual([])
    expect(await (await repo.getMedia(asset.meta.id))?.text()).toBe('png-data')
    await expect(openDB(name, seedVersion)).rejects.toMatchObject({ name: 'VersionError' })
    await repo.close()
  },
)

it('allocates a single sync device identity atomically across concurrent callers', async () => {
  const name = `sync-identity-${crypto.randomUUID()}`
  const repo = createRepository(name)
  await repo.load()
  const first = 'a'.repeat(64)
  const second = 'b'.repeat(64)
  const third = 'c'.repeat(64)
  const [id1, id2, id3] = await Promise.all([
    repo.ensureSyncIdentity(() => first),
    repo.ensureSyncIdentity(() => second),
    repo.ensureSyncIdentity(() => third),
  ])
  expect(id1).toBe(first)
  expect(id2).toBe(first)
  expect(id3).toBe(first)
  expect(await repo.readSyncConfig<{ id: string }>('identity')).toEqual({ id: first })
  await repo.close()
})

it('rejects objects/write and objects/finish after leave without leaving orphaned sync chunks or blobs (R8)', async () => {
  const name = `sync-tx-${crypto.randomUUID()}`
  const repo = createRepository(name)
  await repo.load()
  const groupId = '11111111-2222-4333-8444-555555555555'
  const deviceId = 'a'.repeat(64)
  await repo.syncRequest('start', { groupId, deviceId })

  const bytes = new TextEncoder().encode('hello-sync-chunk')
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  const hash = [...digest].map((b) => b.toString(16).padStart(2, '0')).join('')
  const data = btoa(String.fromCharCode(...bytes))
  const object = {
    kind: 'media',
    id: 'media-tx-1',
    mime: 'text/plain',
    hash,
    size: bytes.byteLength,
  }

  // Write chunk while active, then leave sync before finish.
  await repo.syncRequest('objects/write', { object, offset: 0, data, chunkHash: hash })
  await repo.syncRequest('leave')

  // Writing or finishing after leave must fail cleanly without creating orphaned rows.
  await expect(
    repo.syncRequest('objects/write', { object, offset: 0, data, chunkHash: hash }),
  ).rejects.toThrow('sync-not-enabled')
  await expect(repo.syncRequest('objects/finish', { object })).rejects.toThrow()

  const db = await openDB(name)
  expect(await db.getAll('syncChunks')).toHaveLength(0)
  expect(await db.getAll('syncMediaBlobs')).toHaveLength(0)
  db.close()
  await repo.close()
})

it('upgrades v25 cleanly to v26 with retiredMedia store and recovers after blocking versionchange', async () => {
  const name = `repeaty-v25-${crypto.randomUUID()}`
  const v25 = await openDB(name, 25, {
    upgrade(db) {
      db.createObjectStore('meta')
      db.createObjectStore('assets')
      const decks = db.createObjectStore('decks')
      decks.createIndex('position', 'position')
      decks.createIndex('deckId', ['deckId', 'position'])
    },
  })
  v25.close()
  const repo = createRepository(name)
  const initial = await repo.load()
  expect(initial.revision).toBe(0)
  const inspect = await openDB(name)
  expect(inspect.version).toBe(26)
  expect(inspect.objectStoreNames.contains('retiredMedia')).toBe(true)
  inspect.close()
  // Trigger blocking() on `repo` by deleting or upgrading from another connection;
  // deleting a database triggers a `versionchange` event that invokes `blocking()`.
  await new Promise<void>((resolve, reject) => {
    const req = indexedDB.deleteDatabase(name)
    req.onsuccess = () => resolve()
    req.onerror = () => reject(req.error)
  })
  // After blocking() cleared the cached database promise, repo must reopen cleanly instead of throwing InvalidStateError.
  const reopened = await repo.load()
  expect(reopened.revision).toBe(0)
  await repo.close()
})

it('preserves standalone retired:media across sync apply, snapshot, objects/info, and asset GC while cleaning promoted syncMediaBlobs', async () => {
  const name = `sync-retired-media-${crypto.randomUUID()}`
  const repo = createRepository(name)
  const initial = await repo.load()
  const groupId = '11111111-2222-4333-8444-555555555555'
  const deviceId = 'a'.repeat(64)
  const peerId = 'b'.repeat(64)
  await repo.syncRequest('start', { groupId, deviceId })

  // Stage a multi-chunk media blob (> 256 KiB) via objects/write + objects/finish
  const bytes = new Uint8Array(CHUNK_SIZE + 17)
  bytes.fill(0x5a)
  bytes[0] = 0x89
  bytes[bytes.length - 1] = 0x42
  const hash = await sha256Hex(bytes)
  const standaloneMeta = {
    id: 'standalone-retired-media-1',
    name: 'archived.png',
    type: 'image/png' as const,
    size: bytes.byteLength,
    createdAt: now.toISOString(),
  }
  const object = {
    kind: 'media' as const,
    id: standaloneMeta.id,
    mime: standaloneMeta.type,
    hash,
    size: bytes.byteLength,
  }
  const chunk0 = bytes.subarray(0, CHUNK_SIZE)
  const chunk1 = bytes.subarray(CHUNK_SIZE)
  const w0 = (await repo.syncRequest('objects/write', {
    object,
    offset: 0,
    data: encodeBase64(chunk0),
    chunkHash: await sha256Hex(chunk0),
  })) as { received: number[] }
  expect(w0.received).toEqual([0])
  const infoPartial = (await repo.syncRequest('objects/info', { object })) as {
    complete: boolean
    received: number[]
  }
  expect(infoPartial).toMatchObject({ complete: false, received: [0] })
  await repo.syncRequest('objects/write', {
    object,
    offset: CHUNK_SIZE,
    data: encodeBase64(chunk1),
    chunkHash: await sha256Hex(chunk1),
  })
  await repo.syncRequest('objects/finish', { object })

  // Verify objects/read slices staged chunks accurately
  const readChunk1 = (await repo.syncRequest('objects/read', {
    object,
    offset: CHUNK_SIZE,
  })) as { offset: number; data: string; chunkHash: string }
  expect(readChunk1.offset).toBe(CHUNK_SIZE)
  expect(readChunk1.chunkHash).toBe(await sha256Hex(chunk1))

  // Receive remote event with standalone retired:media and apply it
  const remoteEvent: SyncEvent = {
    protocol: 1,
    groupId,
    id: `${peerId}:1`,
    deviceId: peerId,
    sequence: 1,
    clock: { [peerId]: 0 },
    changes: [
      {
        store: 'retired:media',
        id: standaloneMeta.id,
        before: null,
        after: standaloneMeta,
        position: 0,
      },
    ],
  }
  const received = (await repo.syncRequest('journal/receive', {
    events: [remoteEvent],
  })) as { receivedClock: Record<string, number> }
  expect(received.receivedClock[peerId]).toBe(1)

  const statusBefore = (await repo.syncRequest('journal/status')) as {
    clock: Record<string, number>
    pending: number
  }
  expect(statusBefore.pending).toBe(1)

  await repo.save(initial.library, initial.revision, {
    retired: [],
    sync: {
      expectedClock: statusBefore.clock,
      clock: { ...statusBefore.clock, [peerId]: 1 },
      appliedIds: [remoteEvent.id],
      values: {},
      resolutions: [],
      retiredMedia: { [standaloneMeta.id]: standaloneMeta },
    },
  })

  // Promoted blob must be in `assets`, removed from `syncMediaBlobs`, preserved in `retiredMedia`,
  // included in sync snapshot & objects/info, and protected from asset GC.
  const db = await openDB(name)
  expect(await db.get('syncMediaBlobs', standaloneMeta.id)).toBeUndefined()
  expect(await db.get('retiredMedia', standaloneMeta.id)).toEqual(standaloneMeta)
  db.close()

  const snapResult = (await repo.syncRequest('snapshot')) as { snapshot: SyncSnapshot }
  expect(snapResult.snapshot.retired.media?.[standaloneMeta.id]?.value).toEqual(standaloneMeta)

  const inventory = (await repo.syncRequest('objects/info')) as {
    objects: { kind: string; id: string; hash: string }[]
  }
  expect(
    inventory.objects.some((item) => item.kind === 'media' && item.id === standaloneMeta.id),
  ).toBe(true)

  await repo.backupNow(true, now)
  const assetAfterGc = await repo.getMedia(standaloneMeta.id)
  expect(assetAfterGc).toBeDefined()
  expect(new Uint8Array(await assetAfterGc!.arrayBuffer())).toEqual(bytes)

  // Verify leave() also clears syncDocuments
  const docBytes = new TextEncoder().encode('---\nrepeaty: {}\n---\nbody')
  const docHash = await sha256Hex(docBytes)
  const docObj = {
    kind: 'document' as const,
    id: docHash,
    mime: 'text/markdown',
    hash: docHash,
    size: docBytes.byteLength,
  }
  await repo.syncRequest('objects/write', {
    object: docObj,
    offset: 0,
    data: encodeBase64(docBytes),
    chunkHash: docHash,
  })
  await repo.syncRequest('objects/finish', { object: docObj })
  await repo.syncRequest('leave')
  const afterLeave = await openDB(name)
  expect(await afterLeave.getAll('syncDocuments')).toHaveLength(0)
  afterLeave.close()
  await repo.close()
})

it('diffs retired:media across the aggregate union of retired notes without dropping shared media', async () => {
  const name = `sync-shared-retired-media-${crypto.randomUUID()}`
  const repo = createRepository(name)
  const asset = image()
  let library = fixture({ type: 'reversed' })
  library.media.push(asset.meta)
  library.notes[0]!.frontMedia = [asset.meta.id]
  library = saveNote(
    library,
    { ...input, type: 'reversed', front: 'Second note sharing media', frontMedia: [asset.meta.id] },
    undefined,
    false,
    now,
  )
  const note1 = library.notes[0]!
  const note2 = library.notes[1]!
  let snap = await repo.save(library, 0, { assets: [asset] })

  const groupId = '22222222-3333-4444-8555-666666666666'
  const deviceId = 'c'.repeat(64)
  await repo.syncRequest('start', { groupId, deviceId })

  // Retire the reverse card on both notes so both retiredNotes entries share `asset.meta.id`
  let retiredBoth = saveNote(snap.library, { ...note1, type: 'basic' }, note1.id, true, now)
  retiredBoth = saveNote(retiredBoth, { ...note2, type: 'basic' }, note2.id, true, now)
  snap = await repo.save(retiredBoth, snap.revision)
  const eventsAfterRetire = (await repo.syncRequest('journal/list', {
    clock: {},
  })) as SyncEvent[]
  const retireEvent = eventsAfterRetire.at(-1)!
  expect(
    retireEvent.changes.some(
      (change) => change.store === 'retired:media' && change.id === asset.meta.id && change.after,
    ),
  ).toBe(true)

  // Restore ONLY note1's reverse card while note2 remains retired with the same shared media
  const retired1 = await repo.retiredNote(note1.id)
  const restoredOne = noteLifecycle(
    snap.library,
    { ...note1, type: 'reversed' },
    note1.id,
    retired1,
    false,
    now,
  ).library
  snap = await repo.save(restoredOne, snap.revision)
  const eventsAfterPartialRestore = (await repo.syncRequest('journal/list', {
    clock: { [deviceId]: retireEvent.sequence },
  })) as SyncEvent[]
  const partialRestoreEvent = eventsAfterPartialRestore.at(-1)!
  expect(
    partialRestoreEvent.changes.some(
      (change) => change.store === 'retired:media' && change.id === asset.meta.id,
    ),
  ).toBe(false)
  expect(
    partialRestoreEvent.changes.some((change) => change.before === null && change.after === null),
  ).toBe(false)

  // Now restore note2's reverse card as well -> retired:media must finally be deleted
  const retired2 = await repo.retiredNote(note2.id)
  const restoredTwo = noteLifecycle(
    snap.library,
    { ...note2, type: 'reversed' },
    note2.id,
    retired2,
    false,
    now,
  ).library
  await repo.save(restoredTwo, snap.revision)
  const eventsAfterFullRestore = (await repo.syncRequest('journal/list', {
    clock: { [deviceId]: partialRestoreEvent.sequence },
  })) as SyncEvent[]
  const fullRestoreEvent = eventsAfterFullRestore.at(-1)!
  expect(
    fullRestoreEvent.changes.some(
      (change) =>
        change.store === 'retired:media' && change.id === asset.meta.id && change.after === null,
    ),
  ).toBe(true)
  await repo.close()
})

it('bridges plugin syncValues via readSyncValue/writeSyncValue and enforces 8 MiB list / 10 MiB receive limits', async () => {
  const name = `sync-values-limits-${crypto.randomUUID()}`
  const repo = createRepository(name)
  await repo.load()
  await expect(repo.writeSyncValue('auth', 'token', 'secret')).rejects.toThrow('sync-invalid-data')
  await expect(repo.writeSyncValue('settings', 'theme', 'dark')).rejects.toThrow(
    'sync-invalid-data',
  )
  await repo.writeSyncValue('plugin:reader', 'prefs', { fontSize: 16 })
  expect(await repo.readSyncValue('plugin:reader', 'prefs')).toEqual({ fontSize: 16 })

  const groupId = '33333333-4444-4555-8666-777777777777'
  const deviceId = 'd'.repeat(64)
  await repo.syncRequest('start', { groupId, deviceId })

  const snap0 = (await repo.syncRequest('snapshot')) as {
    snapshot: SyncSnapshot
    status: { clock: Record<string, number> }
  }
  expect(snap0.snapshot.values['plugin:reader']?.prefs?.value).toEqual({ fontSize: 16 })
  const seq0 = snap0.status.clock[deviceId] ?? 0

  // Identical write is a no-op (does not advance clock)
  await repo.writeSyncValue('plugin:reader', 'prefs', { fontSize: 16 })
  const statusAfterNoop = (await repo.syncRequest('journal/status')) as {
    clock: Record<string, number>
  }
  expect(statusAfterNoop.clock[deviceId]).toBe(seq0)

  // Updating and deleting emit valid local sync events
  await repo.writeSyncValue('plugin:reader', 'prefs', { fontSize: 18 })
  await repo.writeSyncValue('settings', 'plugin:heatmap', { enabled: true })
  await repo.writeSyncValue('plugin:reader', 'prefs', null)
  expect(await repo.readSyncValue('plugin:reader', 'prefs')).toBeUndefined()
  expect(await repo.readSyncValue('settings', 'plugin:heatmap')).toEqual({ enabled: true })

  const emitted = (await repo.syncRequest('journal/list', {
    clock: { [deviceId]: seq0 },
  })) as SyncEvent[]
  expect(emitted).toHaveLength(3)
  expect(emitted[0]!.changes[0]).toEqual({
    store: 'values:plugin:reader',
    id: 'prefs',
    before: { fontSize: 16 },
    after: { fontSize: 18 },
    position: 0,
  })
  expect(emitted[1]!.changes[0]).toEqual({
    store: 'values:settings',
    id: 'plugin:heatmap',
    before: null,
    after: { enabled: true },
    position: 0,
  })
  expect(emitted[2]!.changes[0]).toEqual({
    store: 'values:plugin:reader',
    id: 'prefs',
    before: { fontSize: 18 },
    after: null,
  })

  // journal/list caps batch plaintext at 8 MiB while still returning at least one event
  const peerId = 'e'.repeat(64)
  const chunkPayload = 'x'.repeat(5 * 1024 * 1024)
  const big1: SyncEvent = {
    protocol: 1,
    groupId,
    id: `${peerId}:1`,
    deviceId: peerId,
    sequence: 1,
    clock: { [peerId]: 0 },
    changes: [
      { store: 'values:plugin:big', id: 'a', before: null, after: chunkPayload, position: 0 },
    ],
  }
  const big2: SyncEvent = {
    protocol: 1,
    groupId,
    id: `${peerId}:2`,
    deviceId: peerId,
    sequence: 2,
    clock: { [peerId]: 1 },
    changes: [
      { store: 'values:plugin:big', id: 'b', before: null, after: chunkPayload, position: 0 },
    ],
  }
  await repo.syncRequest('journal/receive', { events: [big1, big2] })
  const listed = (await repo.syncRequest('journal/list', {
    clock: {
      [deviceId]: ((await repo.syncRequest('journal/status')) as { clock: Record<string, number> })
        .clock[deviceId]!,
    },
  })) as SyncEvent[]
  // Two 5 MiB events exceed 8 MiB, so journal/list returns only the first one.
  expect(listed.map((ev) => ev.id)).toEqual([`${peerId}:1`])

  // Single event > 10 MiB must be rejected by journal/receive
  const oversized: SyncEvent = {
    protocol: 1,
    groupId,
    id: `${peerId}:3`,
    deviceId: peerId,
    sequence: 3,
    clock: { [peerId]: 2 },
    changes: [
      {
        store: 'values:plugin:big',
        id: 'c',
        before: null,
        after: 'y'.repeat(10 * 1024 * 1024 + 1024),
        position: 0,
      },
    ],
  }
  await expect(repo.syncRequest('journal/receive', { events: [oversized] })).rejects.toThrow(
    'sync-event-limit',
  )
  await repo.close()
})

it('clears an untouched starter library on sync start when clearPristineStarter is requested', async () => {
  const { createStarterDeck } = await import('./sample')
  const name = `sync-clear-starter-${crypto.randomUUID()}`
  const repo = createRepository(name)
  const initial = await repo.load()
  const starter = createStarterDeck('zh-CN', now)
  const saved = await repo.save(starter.library, initial.revision, { assets: starter.assets })
  expect(saved.library.decks).toHaveLength(1)

  const groupId = '44444444-5555-4666-8777-888888888888'
  const deviceId = 'f'.repeat(64)
  await repo.syncRequest('start', { groupId, deviceId, clearPristineStarter: true })

  const events = (await repo.syncRequest('journal/list', { clock: {} })) as SyncEvent[]
  expect(events).toHaveLength(0)

  const reloaded = await repo.load()
  expect(reloaded.library.decks).toHaveLength(0)
  expect(reloaded.library.notes).toHaveLength(0)
  expect(reloaded.revision).toBe(saved.revision + 1)
  await repo.close()
})
