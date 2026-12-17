import { ref, shallowRef, watch } from 'vue'
import { createExportFile } from '@repeaty-platform'
import type { BackupData } from '../core/backups'
import type {
  BackupSummary,
  CheckpointCreateInput,
  CheckpointCreateResult,
  CheckpointDiffResult,
} from '../core/checkpoints'
import { type Library } from '../core/model'
import type { useLibrary } from '../composables/useLibrary'
import type { useStudyClock } from './useStudyClock'
import type { useOperationRunner } from './useOperationRunner'
import type { useAppNavigation } from './useAppNavigation'
import type { useReadingProgress } from '../composables/useReadingProgress'
export function useBackupActions({
  busy,
  now,
  workspace,
  notice,
  run,
  modal,
  readingProgress,
  selectedDeck,
}: {
  busy: ReturnType<typeof useLibrary>['busy']
  now: ReturnType<typeof useStudyClock>['now']
  workspace: ReturnType<typeof useLibrary>
  notice: ReturnType<typeof useOperationRunner>['notice']
  run: ReturnType<typeof useOperationRunner>['run']
  modal: ReturnType<typeof useAppNavigation>['modal']
  readingProgress: ReturnType<typeof useReadingProgress>
  selectedDeck: ReturnType<typeof useAppNavigation>['selectedDeck']
}) {
  const pendingBackup = ref<BackupData>()
  const pendingSnapshot = ref<Library>()
  /** Summary and (best-effort) diff for the restore confirmation of `pendingSnapshot`. */
  const pendingSnapshotSummary = shallowRef<BackupSummary>()
  const pendingSnapshotDiff = shallowRef<CheckpointDiffResult>()
  const upload = ref<HTMLInputElement>()
  const transfer = ref<{ label: string; percent: number }>()
  let transferController: AbortController | undefined
  let transferGeneration = 0
  let snapshotGeneration = 0
  watch(
    workspace.scope,
    () => {
      snapshotGeneration += 1
      transferGeneration += 1
      transferController?.abort(new DOMException('Canceled', 'AbortError'))
      transferController = undefined
      transfer.value = undefined
      pendingBackup.value = undefined
      pendingSnapshot.value = undefined
      pendingSnapshotSummary.value = undefined
      pendingSnapshotDiff.value = undefined
    },
    { flush: 'sync' },
  )
  watch(
    modal,
    (next, previous) => {
      if (next !== 'snapshot' && (previous === 'snapshot' || next !== null)) {
        snapshotGeneration += 1
      }
    },
    { flush: 'sync' },
  )
  const filePicker = (
    window as Window & { showSaveFilePicker?: (options: unknown) => Promise<FileSystemFileHandle> }
  ).showSaveFilePicker?.bind(window)
  function cancelTransfer() {
    transferController?.abort(new DOMException('Canceled', 'AbortError'))
  }
  async function exportData(format: 'archive' | 'json' | 'file' = 'archive') {
    const filename = `repeaty-backup-${now.value.toISOString().slice(0, 10)}.${format === 'json' ? 'json' : 'repeaty'}`
    await exportFile(filename, format, (writable, signal, progress) =>
      format === 'json'
        ? workspace.exportData().then((text) => new Blob([text], { type: 'application/json' }))
        : workspace.exportArchive({ writable, signal, progress }),
    )
  }
  /** Export one library snapshot as a standalone .repeaty package (long-term escape hatch). */
  async function exportSnapshot(id: string) {
    const summary = workspace.backups?.value?.find((entry) => entry.id === id)
    const day = (summary?.createdAt ?? now.value.toISOString()).slice(0, 10)
    await exportFile(
      `repeaty-snapshot-${day}.repeaty`,
      'archive',
      (writable, signal, progress) =>
        workspace.exportCheckpointArchive(id, { writable, signal, progress }),
      '快照已导出为数据包',
    )
  }
  async function exportFile(
    filename: string,
    format: 'archive' | 'json' | 'file',
    produce: (
      writable: WritableStream<Uint8Array> | undefined,
      signal: AbortSignal,
      progress: (percent: number) => void,
    ) => Promise<Blob | undefined | void>,
    successText = '学习库与媒体已导出',
  ) {
    if (transfer.value || busy.value) return
    let writable: WritableStream<Uint8Array> | undefined
    // Claim the export before the first await. The native save dialog can take a while, and a
    // second click during it must not start a parallel export that shares this state.
    const owner = new AbortController()
    const generation = (transferGeneration += 1)
    const expectedScope = workspace.scope.value
    transferController = owner
    transfer.value = { label: '正在准备备份…', percent: 0 }
    const isStale = () =>
      generation !== transferGeneration || workspace.scope.value !== expectedScope
    try {
      if (createExportFile) writable = await createExportFile(filename)
      else if (format === 'file' && filePicker) {
        const handle = await filePicker({
          suggestedName: filename,
          types: [{ description: 'Repeaty backup', accept: { 'application/zip': ['.repeaty'] } }],
        })
        if (isStale()) return
        if (owner.signal.aborted)
          throw owner.signal.reason ?? new DOMException('Canceled', 'AbortError')
        writable = await handle.createWritable()
      }
      if (isStale()) {
        await writable?.abort().catch(() => {})
        writable = undefined
        return
      }
      if (owner.signal.aborted)
        throw owner.signal.reason ?? new DOMException('Canceled', 'AbortError')
      transfer.value = { label: '正在导出备份…', percent: 0 }
      const blob = await produce(writable, owner.signal, (percent) => {
        if (generation === transferGeneration && transfer.value) transfer.value.percent = percent
      })
      if (isStale()) {
        await writable?.abort().catch(() => {})
        writable = undefined
        return
      }
      if (owner.signal.aborted)
        throw owner.signal.reason ?? new DOMException('Canceled', 'AbortError')
      if (blob && writable) await blob.stream().pipeTo(writable)
      else if (blob) {
        const url = URL.createObjectURL(blob),
          link = document.createElement('a')
        link.href = url
        link.download = filename
        link.click()
        setTimeout(() => URL.revokeObjectURL(url), 60_000)
      }
      if (generation === transferGeneration && workspace.scope.value === expectedScope) {
        notice.value = { text: successText, error: false }
      }
    } catch (error) {
      await writable?.abort().catch(() => {})
      if (generation === transferGeneration) {
        notice.value =
          error instanceof DOMException && error.name === 'AbortError'
            ? { text: '已取消备份操作', error: false }
            : {
                text: error instanceof Error ? error : '备份操作失败',
                error: true,
                options: {
                  title: '备份操作失败',
                  channel: 'workspace',
                  raw: error,
                  presentation: 'auto',
                },
              }
      }
    } finally {
      // Only the export that still owns the state may clear it; an earlier superseded run
      // must not remove the progress of the one actually writing.
      if (generation === transferGeneration) {
        transfer.value = undefined
        transferController = undefined
      }
    }
  }
  /**
   * Create a manual snapshot and report honestly whether a new one was written: identical content
   * keeps the latest snapshot (S10), and its label / note / pin are not silently dropped.
   */
  async function createSnapshot(
    input: CheckpointCreateInput,
  ): Promise<CheckpointCreateResult | undefined> {
    let result: CheckpointCreateResult | undefined
    const ok = await run(
      async () => {
        result = await workspace.createCheckpoint(input)
      },
      undefined,
      { context: 'modal:snapshot-create' },
    )
    if (!ok || !result) return undefined
    notice.value = result.created
      ? { text: '快照已创建', error: false }
      : { text: '内容与最近的快照相同，未新建', error: false }
    return result
  }
  async function openSnapshot(id: string) {
    const generation = (snapshotGeneration += 1)
    const expectedScope = workspace.scope.value
    await run(async () => {
      const [snapshot, diff] = await Promise.all([
        workspace.getBackup(id),
        // The diff only enriches the confirmation; a failure must not block restoring.
        Promise.resolve()
          .then(() => workspace.diffCheckpoint?.(id, 0, 1))
          .catch(() => undefined),
      ])
      if (generation !== snapshotGeneration || workspace.scope.value !== expectedScope) return
      pendingSnapshot.value = snapshot
      pendingSnapshotSummary.value = workspace.backups?.value?.find((entry) => entry.id === id)
      pendingSnapshotDiff.value = diff
      modal.value = 'snapshot'
    })
  }
  async function restoreSnapshot() {
    const data = pendingSnapshot.value
    snapshotGeneration += 1
    if (
      data &&
      (await run(() => workspace.restoreSnapshot(data), '快照已恢复', {
        context: 'modal:snapshot',
      }))
    ) {
      readingProgress.clear()
      modal.value = null
      selectedDeck.value = ''
      pendingSnapshot.value = undefined
      pendingSnapshotSummary.value = undefined
      pendingSnapshotDiff.value = undefined
    }
  }
  async function importData(event: Event) {
    const input = event.target as HTMLInputElement
    if (transfer.value || busy.value) {
      input.value = ''
      return
    }
    const file = input.files?.[0]
    if (!file) return
    notice.value = null
    const owner = new AbortController()
    const generation = (transferGeneration += 1)
    const expectedScope = workspace.scope.value
    snapshotGeneration += 1
    transferController = owner
    transfer.value = { label: '正在检查备份…', percent: 0 }
    try {
      const { parseBackupFile } = await import('../core/archive')
      const parsed = await parseBackupFile(file, {
        signal: owner.signal,
        progress: (percent) => {
          if (generation === transferGeneration && transfer.value) transfer.value.percent = percent
        },
      })
      if (generation !== transferGeneration || workspace.scope.value !== expectedScope) return
      pendingBackup.value = parsed
      modal.value = 'import'
    } catch (error) {
      if (generation !== transferGeneration || workspace.scope.value !== expectedScope) return
      notice.value =
        error instanceof DOMException && error.name === 'AbortError'
          ? { text: '已取消备份操作', error: false }
          : {
              text: error instanceof Error ? error : '备份操作失败',
              error: true,
              options: {
                title: '备份操作失败',
                channel: 'workspace',
                raw: error,
                presentation: 'auto',
              },
            }
    } finally {
      if (generation === transferGeneration) {
        transfer.value = undefined
        transferController = undefined
      }
      input.value = ''
    }
  }
  async function restoreBackup() {
    const data = pendingBackup.value
    if (
      data &&
      (await run(() => workspace.restore(data), '备份已恢复', { context: 'modal:import' }))
    ) {
      readingProgress.clear()
      modal.value = null
      pendingBackup.value = undefined
      selectedDeck.value = ''
    }
  }
  return {
    pendingBackup,
    pendingSnapshot,
    pendingSnapshotSummary,
    pendingSnapshotDiff,
    upload,
    transfer,
    filePicker,
    cancelTransfer,
    exportData,
    exportSnapshot,
    createSnapshot,
    openSnapshot,
    restoreSnapshot,
    importData,
    restoreBackup,
  }
}
