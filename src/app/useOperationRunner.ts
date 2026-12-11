import { type DisplayMessage } from '../i18n'
import { ref, watch } from 'vue'
import { useNotifications, type NotifyOptions } from '../notifications'
import { onScopeDispose } from 'vue'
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
  const notice = ref<OperationNotice | null>(null)
  const run = createScopedActionRunner({
    scope: () => workspace.scope.value,
    alive: () => appAlive,
    start: dismissInfoNotifications,
    success(message, options) {
      refreshClock()
      if (options?.context) dismissNotificationContext(options.context)
      notice.value = message ? { text: message, error: false, context: options?.context } : null
    },
    failure(error, options) {
      notice.value = {
        text: error instanceof Error ? error : '操作失败，请重试。',
        error: true,
        context: options?.context,
        options: {
          raw: error,
          channel: 'workspace',
          presentation: options?.presentation ?? 'auto',
        },
      }
    },
  })
  watch(notice, (entry) => {
    if (entry) notify(entry.text, entry.error ? 'error' : 'info', entry.context, entry.options)
  })
  return { notice, run }
}
