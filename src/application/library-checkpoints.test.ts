import 'fake-indexeddb/auto'
import { afterEach, expect, it } from 'vitest'
import { createLibraryState } from '../composables/library-state'
import { createRepository } from '../core/storage'
import { createLibraryService } from './library'
import { fixture, input } from '../core/test-fixtures'
import { parseArchive } from '../core/archive'
import { parseBackup } from '../core/backups'
import type { RetiredNote } from '../core/retirement'

const services: ReturnType<typeof createLibraryService>[] = []
afterEach(async () => {
  for (const service of services.splice(0)) await service.commands.close()
})

async function setup(seed = true) {
  const name = `checkpoints-service-${crypto.randomUUID()}`
  const repo = createRepository(name)
  if (seed) await repo.save(fixture(), 0)
  const state = createLibraryState()
  const service = createLibraryService(state, {
    createWorkspaceRepository: async () => repo,
    desktopEdition: false,
    canReviewCard: () => true,
  })
  services.push(service)
  await service.commands.init()
  return { repo, state, service }
}

it('manages checkpoints, non-mutating snapshot exports, policies, diffs and retired purges via library service', async () => {
  const { repo, state, service } = await setup()
  const cmd = service.commands
  const deckId = state.library.value.decks[0]!.id

  // Initial load already recorded a scheduled checkpoint at rev 1, so createCheckpoint returns created: false truthfully
  const initialDup = await cmd.createCheckpoint({ label: '不会覆盖已有定时快照' })
  expect(initialDup.created).toBe(false)

  // Mutate once so rev 2 has no checkpoint yet, then create a manual pinned checkpoint
  const originalNote = state.library.value.notes[0]!
  await cmd.saveNote(
    { ...input, deckId, front: 'Baseline question', back: originalNote.back },
    originalNote.id,
  )
  const first = await cmd.createCheckpoint({ label: '基准点', note: '初始状态', pinned: true })
  expect(first.created).toBe(true)
  expect(first.checkpoint).toMatchObject({
    kind: 'manual',
    label: '基准点',
    note: '初始状态',
    pinned: true,
  })
  const duplicate = await cmd.createCheckpoint({ label: '不会覆盖' })
  expect(duplicate.created).toBe(false)
  expect(duplicate.checkpoint.id).toBe(first.checkpoint.id)

  // Mutate active library after checkpoint
  await cmd.saveNote({ ...input, deckId, front: 'New card after snapshot', back: 'Answer' })
  await cmd.saveNote(
    { ...input, deckId, front: 'Updated question', back: originalNote.back },
    originalNote.id,
  )

  // Diff checkpoint against active library
  const diff = await cmd.diffCheckpoint(first.checkpoint.id)
  expect(diff.snapshotCounts.notes).toBe(1)
  expect(diff.currentCounts.notes).toBe(2)
  expect(diff.addedNotes).toHaveLength(1)
  expect(diff.modifiedNotes).toHaveLength(1)
  expect(diff.totalChanged).toBe(2)

  // Export checkpoint as portable .repeaty archive and JSON backup without mutating active library
  const activeCountBefore = state.library.value.notes.length
  const archiveBytes = await cmd.exportCheckpointArchive(first.checkpoint.id)
  expect(archiveBytes).toBeDefined()
  const parsedArchive = await parseArchive(archiveBytes!)
  expect(parsedArchive.library.notes).toHaveLength(1)
  expect(parsedArchive.library.notes[0]!.front).toBe('Baseline question')
  const jsonExport = await cmd.exportCheckpointData(first.checkpoint.id)
  const parsedJson = parseBackup(jsonExport)
  expect(parsedJson.library.notes).toHaveLength(1)
  expect(state.library.value.notes).toHaveLength(activeCountBefore)

  // Update checkpoint metadata & policy
  const updated = await cmd.updateCheckpoint({
    id: first.checkpoint.id,
    label: '重命名基准点',
    pinned: false,
  })
  expect(updated).toMatchObject({ label: '重命名基准点', pinned: false })

  const nextPolicy = await cmd.setCheckpointPolicy({
    scheduledIntervalMinutes: 15,
    keepOperationCount: 15,
    keepOperationDays: 14,
    keepScheduledHourlyHours: 12,
    keepScheduledDailyDays: 10,
  })
  expect(nextPolicy.scheduledIntervalMinutes).toBe(15)
  expect(await cmd.getCheckpointPolicy()).toEqual(nextPolicy)

  // Dry-run and real prune + storage breakdown
  const second = await cmd.createCheckpoint({ label: '第二点' })
  expect(second.created).toBe(true)
  const dryPrune = await cmd.pruneCheckpoints({ unpinnedOperations: true }, true)
  expect(dryPrune.dryRun).toBe(true)
  const breakdown = await cmd.getStorageBreakdown()
  expect(breakdown.dbBytes).toBeGreaterThanOrEqual(0)
  expect(breakdown.historyBytes).toBeGreaterThanOrEqual(0)

  // Delete first checkpoint & verify backups ref refreshes
  const deleted = await cmd.deleteCheckpoints([first.checkpoint.id])
  expect(deleted.deleted).toBe(1)
  expect(state.backups.value.some((b) => b.id === first.checkpoint.id)).toBe(false)

  // Purge retired note permanently
  const retiredEntry: RetiredNote = {
    revision: 0,
    note: { ...originalNote, id: 'retired-note-1', front: 'Retired note' },
    document: null,
    cards: [],
    reviews: [],
    practices: [],
    attempts: [],
    media: [],
  }
  const current = await repo.load()
  await repo.save(current.library, current.revision, { retired: [retiredEntry] })
  expect((await repo.retiredNotes()).some((entry) => entry.note?.id === 'retired-note-1')).toBe(
    true,
  )
  const purged = await cmd.purgeRetiredNotes(['retired-note-1'])
  expect(purged.purged).toBe(1)
  expect(await repo.retiredNotes()).toEqual([])
})
