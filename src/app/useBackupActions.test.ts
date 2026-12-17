// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'
import { useBackupActions } from './useBackupActions'
import { emptyLibrary, type Library } from '../core/model'
import { fixture } from '../core/test-fixtures'
import type { useLibrary } from '../composables/useLibrary'
import type { useOperationRunner } from './useOperationRunner'
import type { useAppNavigation } from './useAppNavigation'
import type { useReadingProgress } from '../composables/useReadingProgress'

const archiveMock = vi.hoisted(() => ({
  parseBackupFile: vi.fn(),
}))
vi.mock('../core/archive', () => archiveMock)

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup()
  vi.restoreAllMocks()
})

function setup() {
  const scope = ref('local:one')
  const busy = ref(false)
  const now = ref(new Date('2026-12-11T00:00:00.000Z'))
  const notice = ref<ReturnType<typeof useOperationRunner>['notice']['value']>(null)
  const modal = ref<ReturnType<typeof useAppNavigation>['modal']['value']>(null)
  const selectedDeck = ref('')
  const getBackup = vi.fn<(id: string) => Promise<Library>>()
  const exportArchive = vi.fn()
  const exportData = vi.fn(async () => JSON.stringify(emptyLibrary()))
  const restoreSnapshot = vi.fn(async () => {})
  const restore = vi.fn(async () => {})
  const createCheckpoint = vi.fn()
  const diffCheckpoint = vi.fn()
  const backups = ref<unknown[]>([])
  const workspace = {
    createCheckpoint,
    diffCheckpoint,
    backups,
    scope,
    busy,
    getBackup,
    exportArchive,
    exportData,
    restoreSnapshot,
    restore,
  } as unknown as ReturnType<typeof useLibrary>
  const run = vi.fn(async (action: () => Promise<void>) => {
    await action()
    return true
  }) as unknown as ReturnType<typeof useOperationRunner>['run']
  const readingProgress = { clear: vi.fn() } as unknown as ReturnType<typeof useReadingProgress>

  const owner = effectScope()
  const actions = owner.run(() =>
    useBackupActions({
      busy,
      now,
      workspace,
      notice,
      run,
      modal,
      readingProgress,
      selectedDeck,
    }),
  )!
  cleanups.push(() => owner.stop())
  return {
    scope,
    busy,
    notice,
    modal,
    getBackup,
    exportArchive,
    exportData,
    createCheckpoint,
    diffCheckpoint,
    backups,
    actions,
  }
}

describe('useBackupActions concurrency guards (R7)', () => {
  it('ignores an out-of-order older openSnapshot response when a newer snapshot was requested', async () => {
    const { actions, getBackup, modal } = setup()
    const snapA = { ...fixture(), decks: [{ ...fixture().decks[0]!, name: 'Snapshot A' }] }
    const snapB = { ...fixture(), decks: [{ ...fixture().decks[0]!, name: 'Snapshot B' }] }
    const first = deferred<Library>()
    const second = deferred<Library>()
    getBackup.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)

    const pA = actions.openSnapshot('snap-a')
    const pB = actions.openSnapshot('snap-b')

    second.resolve(snapB)
    await pB
    expect(actions.pendingSnapshot.value?.decks[0]?.name).toBe('Snapshot B')
    expect(modal.value).toBe('snapshot')

    first.resolve(snapA)
    await pA
    expect(actions.pendingSnapshot.value?.decks[0]?.name).toBe('Snapshot B')
  })

  it('ignores a late openSnapshot resolution after switching workspace scope', async () => {
    const { actions, getBackup, modal, scope } = setup()
    const first = deferred<Library>()
    getBackup.mockReturnValueOnce(first.promise)

    const opening = actions.openSnapshot('snap-old')
    scope.value = 'local:two'
    first.resolve(fixture())
    await opening

    expect(actions.pendingSnapshot.value).toBeUndefined()
    expect(modal.value).toBeNull()
  })

  it('rejects concurrent importData while an export transfer is active without clobbering transfer state', async () => {
    const { actions, exportArchive } = setup()
    const exporting = deferred<Blob>()
    exportArchive.mockReturnValueOnce(exporting.promise)
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})

    const exportTask = actions.exportData('archive')
    expect(actions.transfer.value?.label).toBe('正在导出备份…')

    const input = document.createElement('input')
    Object.defineProperty(input, 'files', {
      value: [new File(['{}'], 'backup.json', { type: 'application/json' })],
    })
    await actions.importData({ target: input } as unknown as Event)

    // Import was rejected cleanly while export kept owning transfer state.
    expect(archiveMock.parseBackupFile).not.toHaveBeenCalled()
    expect(actions.transfer.value?.label).toBe('正在导出备份…')

    exporting.resolve(new Blob(['zip']))
    await exportTask
    expect(actions.transfer.value).toBeUndefined()
    expect(createObjectURL).toHaveBeenCalledOnce()
  })

  it('aborts file-picker export and never reads the new workspace if scope switches during save picker', async () => {
    const pickerGate = deferred<FileSystemFileHandle>()
    const writableAbort = vi.fn(async () => {})
    const writable = { abort: writableAbort } as unknown as FileSystemWritableFileStream
    const createWritable = vi.fn(async () => writable)
    const picker = vi.fn(() => pickerGate.promise)
    ;(window as Window & { showSaveFilePicker?: unknown }).showSaveFilePicker = picker
    try {
      const { actions, scope, exportArchive, notice } = setup()
      const exporting = actions.exportData('file')
      scope.value = 'local:two'
      pickerGate.resolve({ createWritable } as unknown as FileSystemFileHandle)
      await exporting
      expect(createWritable).not.toHaveBeenCalled()
      expect(exportArchive).not.toHaveBeenCalled()
      expect(notice.value).toBeNull()

      // Switch while createWritable() is awaiting -> must abort writable and skip exportArchive.
      const writableGate = deferred<FileSystemWritableFileStream>()
      picker.mockResolvedValueOnce({
        createWritable: () => writableGate.promise,
      } as unknown as FileSystemFileHandle)
      const second = actions.exportData('file')
      await vi.waitFor(() => expect(picker).toHaveBeenCalledTimes(2))
      scope.value = 'local:three'
      writableGate.resolve(writable)
      await second
      expect(writableAbort).toHaveBeenCalledOnce()
      expect(exportArchive).not.toHaveBeenCalled()
      expect(notice.value).toBeNull()
    } finally {
      delete (window as Window & { showSaveFilePicker?: unknown }).showSaveFilePicker
    }
  })

  it('cancels json export cleanly without downloading when scope switches or user cancels', async () => {
    const { actions, scope, exportData, notice } = setup()
    const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:json')
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    const firstGate = deferred<string>()
    exportData.mockReturnValueOnce(firstGate.promise)

    const switching = actions.exportData('json')
    scope.value = 'local:two'
    firstGate.resolve(JSON.stringify(emptyLibrary()))
    await switching
    expect(createObjectURL).not.toHaveBeenCalled()
    expect(click).not.toHaveBeenCalled()
    expect(notice.value).toBeNull()

    const secondGate = deferred<string>()
    exportData.mockReturnValueOnce(secondGate.promise)
    const canceling = actions.exportData('json')
    actions.cancelTransfer()
    secondGate.resolve(JSON.stringify(emptyLibrary()))
    await canceling
    expect(createObjectURL).not.toHaveBeenCalled()
    expect(click).not.toHaveBeenCalled()
    expect(notice.value).toEqual({ text: '已取消备份操作', error: false })
  })
})

describe('useBackupActions snapshots', () => {
  const summary = {
    id: 'snap',
    createdAt: '2026-12-10T00:00:00.000Z',
    revision: 4,
    reason: '手动快照',
    cards: 1,
    notes: 1,
    sources: 0,
    kind: 'manual' as const,
    label: '考前整理完',
    note: null,
    pinned: true,
    estimatedPinnedBytes: 0,
  }
  it('reports honestly when a manual snapshot was deduplicated (S10)', async () => {
    const { actions, createCheckpoint, notice } = setup()
    createCheckpoint.mockResolvedValueOnce({ created: true, checkpoint: summary })
    await actions.createSnapshot({ label: '考前整理完', pinned: true })
    expect(createCheckpoint).toHaveBeenCalledWith({ label: '考前整理完', pinned: true })
    expect(notice.value).toEqual({ text: '快照已创建', error: false })

    createCheckpoint.mockResolvedValueOnce({ created: false, checkpoint: summary })
    const result = await actions.createSnapshot({})
    expect(result?.created).toBe(false)
    expect(notice.value).toEqual({ text: '内容与最近的快照相同，未新建', error: false })
  })

  it('opens the restore confirmation with the summary and a best-effort diff', async () => {
    const { actions, getBackup, diffCheckpoint, backups, modal } = setup()
    backups.value = [summary]
    getBackup.mockResolvedValueOnce(fixture())
    diffCheckpoint.mockRejectedValueOnce(new Error('diff unavailable'))
    await actions.openSnapshot('snap')
    expect(modal.value).toBe('snapshot')
    expect(actions.pendingSnapshotSummary.value).toEqual(summary)
    expect(actions.pendingSnapshotDiff.value).toBeUndefined()
    expect(diffCheckpoint).toHaveBeenCalledWith('snap', 0, 1)
  })
})
