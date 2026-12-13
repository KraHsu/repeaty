import { describe, expect, it, vi } from 'vitest'
import { createLibraryService } from './library'
import type { LibraryRepository, LibraryState } from './library-context'
import { emptyLibrary, type Library } from '../core/model'
import { fixture } from '../core/test-fixtures'
import { addSource, prepareSource } from '../core/sources'

function cell<T>(value: T) {
  return { value }
}

function deferred<T = void>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function createFakeRepo(initial: Library, scopeName = 'local:test') {
  let current = initial
  let rev = 1
  const blobs = new Map<string, Blob>()
  const saveHooks: Array<() => Promise<void>> = []
  const backupHooks: Array<() => Promise<void>> = []
  const repo = {
    scope: () => scopeName,
    async load() {
      return { revision: rev, library: current }
    },
    async save(next: Library, expectedRevision: number) {
      const hook = saveHooks.shift()
      if (hook) await hook()
      if (expectedRevision !== rev) throw new Error('revision-conflict')
      rev += 1
      current = next
      return { revision: rev, library: current }
    },
    async completeLibrary() {
      return current
    },
    async backupNow() {
      const hook = backupHooks.shift()
      if (hook) await hook()
    },
    async listBackups() {
      return []
    },
    async getBackup() {
      return current
    },
    async getMedia(id: string) {
      return blobs.get(id)
    },
    async getAttempt() {
      throw new Error('not-found')
    },
    async readAttemptBatch() {
      return []
    },
    async queryCards() {
      return { cards: [], total: 0, eligible: 0, studyIds: [] }
    },
    async close() {},
  }
  return { repo, blobs, saveHooks, backupHooks, revision: () => rev }
}

async function createService(initial: Library = fixture()) {
  const { repo, blobs, saveHooks, backupHooks, revision } = createFakeRepo(initial)
  const state: LibraryState = {
    library: cell(emptyLibrary()),
    scope: cell(''),
    ready: cell(false),
    busy: cell(false),
    loadError: cell(''),
    backupError: cell(''),
    backups: cell([]),
    readingUndo: cell(undefined),
    operations: cell([]),
    redoOperations: cell([]),
  }
  const service = createLibraryService(state, {
    createWorkspaceRepository: async () => repo as unknown as LibraryRepository,
    desktopEdition: false,
    canReviewCard: () => true,
  })
  await service.commands.init()
  return { state, service, repo, blobs, saveHooks, backupHooks, revision }
}

describe('library FIFO exclusive write queue (R4)', () => {
  it('serializes multiple concurrent queued writers without thundering-herd busy errors', async () => {
    const base = fixture()
    const prepared = prepareSource({
      title: 'Reading Note',
      url: '',
      format: 'plain',
      content: 'Paragraph one.\nParagraph two.',
    })
    const initial = addSource(base, prepared.source, prepared.asset)
    const { state, service, blobs, saveHooks, revision } = await createService(initial)
    blobs.set(prepared.asset.meta.id, prepared.asset.blob)

    const firstStarted = deferred()
    const firstGate = deferred()
    saveHooks.push(async () => {
      firstStarted.resolve()
      await firstGate.promise
    })

    const p1 = service.commands.saveSourceReading(
      {
        sourceId: prepared.source.id,
        mediaId: prepared.source.mediaId,
        scope: state.scope.value,
        position: { offset: 5, fraction: 0, view: 'source' },
      },
      new Date('2026-12-11T10:00:00.000Z'),
    )
    const p2 = service.commands.recordStudyActivity(
      [
        {
          id: 'act-1',
          kind: 'reading',
          studyDay: '2026-12-11',
          startedAt: '2026-12-11T09:59:00.000Z',
          endedAt: '2026-12-11T10:00:00.000Z',
          activeMs: 5_000,
        },
      ],
      state.scope.value,
    )
    const p3 = service.commands.saveSourceReading(
      {
        sourceId: prepared.source.id,
        mediaId: prepared.source.mediaId,
        scope: state.scope.value,
        position: { offset: 12, fraction: 0, view: 'source' },
      },
      new Date('2026-12-11T10:01:00.000Z'),
    )

    await firstStarted.promise
    expect(state.busy.value).toBe(true)
    firstGate.resolve()
    await Promise.all([p1, p2, p3])

    expect(state.busy.value).toBe(false)
    expect(revision()).toBe(4)
    expect(state.library.value.sources[0]?.reading?.offset).toBe(12)
    expect(state.library.value.studyActivity).toHaveLength(1)
    expect(state.library.value.studyActivity[0]?.activeMs).toBe(5_000)
  })

  it('keeps savingDone pending during exportData so queued writes wait instead of throwing busy', async () => {
    const { state, service, repo } = await createService(fixture())
    const exportGate = deferred<Library>()
    const spy = vi.spyOn(repo, 'completeLibrary').mockImplementationOnce(() => exportGate.promise)

    const exporting = service.commands.exportData()
    expect(state.busy.value).toBe(true)

    const activity = service.commands.recordStudyActivity(
      [
        {
          id: 'act-export',
          kind: 'other',
          studyDay: '2026-12-11',
          startedAt: '2026-12-11T10:00:00.000Z',
          endedAt: '2026-12-11T10:00:05.000Z',
          activeMs: 5_000,
        },
      ],
      state.scope.value,
    )

    // Queued writer must wait until export completes rather than rejecting immediately.
    await Promise.resolve()
    expect(state.library.value.studyActivity).toHaveLength(0)

    exportGate.resolve(state.library.value)
    await expect(exporting).resolves.toEqual(expect.any(String))
    await expect(activity).resolves.toBeUndefined()
    expect(spy).toHaveBeenCalledOnce()
    expect(state.busy.value).toBe(false)
    expect(state.library.value.studyActivity).toHaveLength(1)
  })

  it('rejects queued writes with domain stale error when close() invalidates the epoch', async () => {
    const base = fixture()
    const prepared = prepareSource({
      title: 'Close Test',
      url: '',
      format: 'plain',
      content: 'Content',
    })
    const { state, service, saveHooks } = await createService(
      addSource(base, prepared.source, prepared.asset),
    )

    const started = deferred()
    const gate = deferred()
    saveHooks.push(async () => {
      started.resolve()
      await gate.promise
    })

    const first = service.commands.saveSourceReading(
      {
        sourceId: prepared.source.id,
        mediaId: prepared.source.mediaId,
        scope: state.scope.value,
        position: { offset: 1, fraction: 0, view: 'source' },
      },
      new Date('2026-12-11T10:00:00.000Z'),
    )
    const queued = service.commands.saveSourceReading(
      {
        sourceId: prepared.source.id,
        mediaId: prepared.source.mediaId,
        scope: state.scope.value,
        position: { offset: 2, fraction: 0, view: 'source' },
      },
      new Date('2026-12-11T10:01:00.000Z'),
    )
    const rejected = expect(queued).rejects.toThrow('学习库已变化')
    await started.promise
    const closing = service.commands.close()

    gate.resolve()
    await first
    await rejected
    await closing
    expect(state.busy.value).toBe(false)
  })

  it('keeps busy=true and savingDone pending across queued handoff so reads/backups/replaceRepository cannot interleave', async () => {
    const base = fixture()
    const prepared = prepareSource({
      title: 'Handoff Test',
      url: '',
      format: 'plain',
      content: 'Paragraph one.',
    })
    const { state, service, repo, blobs, saveHooks } = await createService(
      addSource(base, prepared.source, prepared.asset),
    )
    blobs.set(prepared.asset.meta.id, prepared.asset.blob)

    const firstStarted = deferred()
    const firstGate = deferred()
    const secondStarted = deferred()
    const secondGate = deferred()
    saveHooks.push(async () => {
      firstStarted.resolve()
      await firstGate.promise
    })
    saveHooks.push(async () => {
      secondStarted.resolve()
      await secondGate.promise
    })

    const p1 = service.commands.saveSourceReading(
      {
        sourceId: prepared.source.id,
        mediaId: prepared.source.mediaId,
        scope: state.scope.value,
        position: { offset: 1, fraction: 0, view: 'source' },
      },
      new Date('2026-12-11T10:00:00.000Z'),
    )
    const p2 = service.commands.saveSourceReading(
      {
        sourceId: prepared.source.id,
        mediaId: prepared.source.mediaId,
        scope: state.scope.value,
        position: { offset: 2, fraction: 0, view: 'source' },
      },
      new Date('2026-12-11T10:01:00.000Z'),
    )
    await firstStarted.promise

    const events: string[] = []
    const getSourceTask = service.commands.getSource(prepared.source.id).then((text) => {
      events.push('getSource')
      return text
    })
    const backupSpy = vi.spyOn(repo, 'backupNow')

    // Track whether busy ever dips to false during handoff from p1 to p2.
    let busyDipped = false
    const onP1Done = p1.then(() => {
      events.push('p1')
      if (!state.busy.value) busyDipped = true
      expect(() => service.commands.localLearningSnapshot(state.scope.value)).toThrow()
      void service.commands.backupNow()
    })

    firstGate.resolve()
    await onP1Done
    await secondStarted.promise
    expect(busyDipped).toBe(false)
    expect(state.busy.value).toBe(true)
    expect(backupSpy).not.toHaveBeenCalled()
    expect(events).toEqual(['p1'])

    const replacement = createFakeRepo(fixture(), 'local:other').repo
    await expect(
      service.commands.replaceRepository(replacement as unknown as LibraryRepository),
    ).rejects.toThrow('正在保存')

    secondGate.resolve()
    await p2
    await getSourceTask
    expect(events).toEqual(['p1', 'getSource'])
    expect(state.busy.value).toBe(false)
  })

  it('waits for in-flight initializeWorkspace in load() before close() releases the repository', async () => {
    const loadStarted = deferred()
    const loadGate = deferred<{ revision: number; library: Library }>()
    const events: string[] = []
    const { repo } = createFakeRepo(fixture())
    repo.load = async () => {
      events.push('load:start')
      loadStarted.resolve()
      const result = await loadGate.promise
      events.push('load:end')
      return result
    }
    repo.close = async () => {
      events.push('repo:close')
    }
    const state: LibraryState = {
      library: cell(emptyLibrary()),
      scope: cell(''),
      ready: cell(false),
      busy: cell(false),
      loadError: cell(''),
      backupError: cell(''),
      backups: cell([]),
      readingUndo: cell(undefined),
      operations: cell([]),
      redoOperations: cell([]),
    }
    const service = createLibraryService(state, {
      createWorkspaceRepository: async () => repo as unknown as LibraryRepository,
      desktopEdition: false,
      canReviewCard: () => true,
    })

    const initializing = service.commands.init()
    await loadStarted.promise
    const closing = service.commands.close()
    await Promise.resolve()
    expect(events).toEqual(['load:start'])

    loadGate.resolve({ revision: 1, library: fixture() })
    await Promise.all([initializing, closing])
    expect(events).toEqual(['load:start', 'load:end', 'repo:close'])
    expect(state.ready.value).toBe(false)
  })

  it('rejects addSample if workspace scope changes before committing', async () => {
    const { state, service } = await createService(fixture())
    const decksBefore = state.library.value.decks.length
    const pending = service.commands.addSample()
    state.scope.value = 'local:switched'
    await expect(pending).rejects.toThrow('学习库内容已变化')
    expect(state.library.value.decks).toHaveLength(decksBefore)
  })
})
