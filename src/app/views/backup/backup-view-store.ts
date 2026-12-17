import { defineStore } from 'pinia'
import { reactive, shallowRef } from 'vue'

export type BackupTab = 'overview' | 'snapshots' | 'full' | 'transfer' | 'storage'

/** Cross-page request to focus specific snapshots (attachments → 快照 tab). */
export interface SnapshotFocusRequest {
  revisions: number[]
  ids: string[]
  /** Open the delete confirmation for the focused snapshots right away. */
  cleanup: boolean
  token: number
}

let focusToken = 0

/**
 * Per-application view state for 备份与恢复. Pinia keeps it isolated per app instance; it only
 * carries UI navigation requests, never learning data, file handles or repositories.
 */
export const useBackupViewStore = defineStore('backup-view', () => {
  const tab = shallowRef<BackupTab>('overview')
  const snapshotFocus = shallowRef<SnapshotFocusRequest>()
  function open(next: BackupTab) {
    tab.value = next
  }
  function focusSnapshots(input: { revisions?: number[]; ids?: string[]; cleanup?: boolean }) {
    snapshotFocus.value = {
      revisions: [...(input.revisions ?? [])],
      ids: [...(input.ids ?? [])],
      cleanup: Boolean(input.cleanup),
      token: ++focusToken,
    }
    tab.value = 'snapshots'
  }
  function consumeSnapshotFocus() {
    const value = snapshotFocus.value
    snapshotFocus.value = undefined
    return value
  }
  function reset() {
    tab.value = 'overview'
    snapshotFocus.value = undefined
  }
  return { tab, snapshotFocus, open, focusSnapshots, consumeSnapshotFocus, reset }
})

/** Component-safe accessor: falls back to a detached store when no Pinia is installed (tests). */
export function useBackupView() {
  try {
    return useBackupViewStore()
  } catch {
    return detached()
  }
}

let fallback: ReturnType<typeof useBackupViewStore> | undefined
function detached() {
  if (fallback) return fallback
  const tab = shallowRef<BackupTab>('overview')
  const snapshotFocus = shallowRef<SnapshotFocusRequest>()
  // reactive() unwraps refs the same way a Pinia setup store does.
  fallback = reactive({
    tab,
    snapshotFocus,
    open(next: BackupTab) {
      tab.value = next
    },
    focusSnapshots(input: { revisions?: number[]; ids?: string[]; cleanup?: boolean }) {
      snapshotFocus.value = {
        revisions: [...(input.revisions ?? [])],
        ids: [...(input.ids ?? [])],
        cleanup: Boolean(input.cleanup),
        token: ++focusToken,
      }
      tab.value = 'snapshots'
    },
    consumeSnapshotFocus() {
      const value = snapshotFocus.value
      snapshotFocus.value = undefined
      return value
    },
    reset() {
      tab.value = 'overview'
      snapshotFocus.value = undefined
    },
  }) as unknown as ReturnType<typeof useBackupViewStore>
  return fallback
}

/** Test helper: forget the detached fallback between mounts. */
export function resetDetachedBackupView() {
  fallback = undefined
}
