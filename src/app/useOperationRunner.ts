import { type DisplayMessage } from '../i18n'
import { computed, onScopeDispose, ref, watch, type Ref } from 'vue'
import { useNotifications, type NotifyOptions } from '../notifications'
import type { useLibrary } from '../composables/useLibrary'
import type { useStudyClock } from './useStudyClock'
import { createScopedActionRunner } from '../application/scoped-actions'

export interface OperationNotice {
  text: DisplayMessage
  error: boolean
  context?: string
  options?: NotifyOptions
}

export function useOperationRunner({
  workspace,
  refreshClock,
}: {
  workspace: ReturnType<typeof useLibrary>
  refreshClock: ReturnType<typeof useStudyClock>['refreshClock']
}) {
  const { notify, dismissInfoNotifications, dismissNotificationContext } = useNotifications()

  let appAlive = true
  onScopeDispose(() => {
    appAlive = false
  })
  const noticeState = ref<OperationNotice | null>(null)
  const actionNotice = ref<OperationNotice | null>(null)
  const notice: Ref<OperationNotice | null> = computed<OperationNotice | null>({
    get: () => noticeState.value,
    set: (entry) => {
      noticeState.value = entry
      if (entry === null) {
        actionNotice.value = null
        return
      }
      notify(entry.text, entry.error ? 'error' : 'info', entry.context, entry.options)
    },
  })
  watch(
    () => workspace.scope.value,
    () => {
      noticeState.value = null
      actionNotice.value = null
    },
    { flush: 'sync' },
  )
  const run = createScopedActionRunner({
    scope: () => workspace.scope.value,
    alive: () => appAlive,
    start: dismissInfoNotifications,
    success(message, options) {
      refreshClock()
      if (options?.context) dismissNotificationContext(options.context)
      if (!options?.context || actionNotice.value?.context === options.context) {
        actionNotice.value = null
      }
      if (message) notify(message, 'info', options?.context)
    },
    failure(error, options) {
      const entry: OperationNotice = {
        text: error instanceof Error ? error : '操作失败，请重试。',
        error: true,
        context: options?.context,
        options: {
          raw: error,
          channel: 'workspace',
          presentation: options?.presentation ?? 'auto',
        },
      }
      notify(entry.text, 'error', entry.context, entry.options)
      if (options?.context) {
        actionNotice.value = entry
      }
    },
  })
  function modalError(context: string) {
    return actionNotice.value?.error && actionNotice.value.context === context
      ? actionNotice.value.text
      : undefined
  }
  return { notice, actionNotice, modalError, run }
}
