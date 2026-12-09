import { readonly } from 'vue'
import { getActivePinia, storeToRefs, type Pinia } from 'pinia'
import { useNotificationStore } from './stores/notifications'
export type { Notification, NotificationAction, NotifyOptions } from './stores/notifications'
export function useNotifications(pinia?: Pinia) {
  const store = useNotificationStore(pinia)
  return {
    notifications: readonly(storeToRefs(store).entries),
    notify: store.notify,
    dismissNotification: store.dismissNotification,
    clearNotifications: store.clearNotifications,
    dismissInfoNotifications: store.dismissInfoNotifications,
    dismissNotificationContext: store.dismissNotificationContext,
  }
}

/** Safe accessor for standalone component unit tests mounted without Pinia. */
export function useOptionalNotifications(pinia?: Pinia) {
  if (!pinia && !getActivePinia()) return undefined
  return useNotifications(pinia)
}
