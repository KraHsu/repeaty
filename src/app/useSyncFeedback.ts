import { watch, type Ref } from 'vue'
import { t } from '../i18n'
import type { useNotifications } from '../notifications'
import type { SyncUiState } from '../sync/ui'

export interface UseSyncFeedbackOptions {
  state: Readonly<Ref<SyncUiState>>
  scope: Readonly<Ref<string>>
  notify: ReturnType<typeof useNotifications>['notify']
  openSyncSettings: (options?: { openConflicts?: boolean }) => void
}

export function hasUnresolvedSyncConflicts(state: SyncUiState): boolean {
  if (state.conflicts.some((item) => item.resolvable === false || item.kind === 'structure')) {
    return true
  }
  if (typeof state.unresolvedConflictCount === 'number') {
    return state.unresolvedConflictCount > 0
  }
  return state.conflicts.some((item) => !item.choice)
}

function isQuietUpToDateMessage(message: string): boolean {
  const trimmed = message.trim()
  return trimmed === '已是最新' || t(trimmed) === t('已是最新')
}

/** Application-scoped sync notifications with deep-links; quiet up-to-date messages stay silent. */
export function useSyncFeedback({
  state,
  scope,
  notify,
  openSyncSettings,
}: UseSyncFeedbackOptions) {
  let activeScope = scope.value

  const stopScope = watch(
    scope,
    (next) => {
      activeScope = next
    },
    { flush: 'sync' },
  )

  const stopMessage = watch(
    () => state.value.message,
    (message) => {
      if (!message || scope.value !== activeScope) return
      if (isQuietUpToDateMessage(message)) return
      const current = state.value
      const expectedScope = scope.value
      const conflicts = hasUnresolvedSyncConflicts(current)
      const pending = current.pending > 0 || Boolean(current.autoApplyPending)
      if (conflicts) {
        notify(message, 'warning', 'sync', {
          title: '同步冲突',
          action: {
            label: '去处理',
            run: () => {
              if (scope.value === expectedScope) openSyncSettings({ openConflicts: true })
            },
          },
        })
        return
      }
      if (pending) {
        notify(message, 'info', 'sync', {
          title: '同步提示',
          skipLog: true,
          action: {
            label: '去处理',
            run: () => {
              if (scope.value === expectedScope) openSyncSettings({ openConflicts: false })
            },
          },
        })
        return
      }
      notify(message, 'info', 'sync', {
        title: '同步提示',
        skipLog: true,
      })
    },
  )

  const stopError = watch(
    () => state.value.error,
    (errorMessage) => {
      if (!errorMessage || scope.value !== activeScope) return
      const expectedScope = scope.value
      const openConflicts = hasUnresolvedSyncConflicts(state.value)
      notify(errorMessage, 'error', 'sync', {
        title: '学习库同步异常',
        presentation: 'toast',
        action: {
          label: '去处理',
          run: () => {
            if (scope.value === expectedScope) openSyncSettings({ openConflicts })
          },
        },
      })
    },
  )

  return () => {
    stopScope()
    stopMessage()
    stopError()
  }
}
