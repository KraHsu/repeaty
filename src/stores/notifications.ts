import { defineStore } from 'pinia'
import { shallowRef } from 'vue'
import { t, type DisplayMessage } from '../i18n'
import type { NotificationLevel } from '../preferences'
import { semanticizeNotification, type LogChannel, type SemanticOptions } from '../semantic-errors'
import { useLogStore } from './logs'

export interface NotificationAction {
  label: DisplayMessage
  run: () => void
}

export interface NotifyOptions extends Omit<SemanticOptions, 'level' | 'context'> {
  action?: NotificationAction
  skipLog?: boolean
  autoDismissMs?: number
}

export interface Notification {
  id: number
  title?: DisplayMessage
  text: DisplayMessage
  hint?: DisplayMessage
  level: NotificationLevel
  mode: 'toast' | 'modal'
  channel: LogChannel
  code?: string
  hasRaw: boolean
  logId?: number
  context?: string
  action?: NotificationAction
  autoDismissMs?: number
}

export const useNotificationStore = defineStore('notifications', () => {
  const logs = useLogStore()
  const entries = shallowRef<Notification[]>([])
  let id = 0

  function notify(
    text: DisplayMessage,
    level: NotificationLevel = 'info',
    context?: string,
    options?: NotifyOptions,
  ) {
    const semantic = semanticizeNotification(text, { ...options, level, context })
    const duplicate = entries.value.find(
      (entry) =>
        entry.level === level &&
        entry.mode === semantic.mode &&
        entry.context === context &&
        t(entry.text) === t(semantic.text),
    )
    if (duplicate) return duplicate.id
    const logId = options?.skipLog
      ? undefined
      : logs.append({
          level,
          channel: semantic.channel,
          summary: semantic.text,
          raw: semantic.raw,
          code: semantic.code,
          context,
        })
    const entry: Notification = {
      id: ++id,
      title: semantic.title,
      text: semantic.text,
      hint: semantic.hint,
      level,
      mode: semantic.mode,
      channel: semantic.channel,
      code: semantic.code,
      hasRaw: semantic.raw !== undefined,
      logId,
      context,
      action: options?.action,
      autoDismissMs: options?.autoDismissMs,
    }
    entries.value = [
      ...(level === 'info'
        ? entries.value.filter((current) => current.level !== 'info')
        : entries.value),
      entry,
    ]
    return entry.id
  }

  function dismissNotification(targetId: number) {
    entries.value = entries.value.filter((entry) => entry.id !== targetId)
  }

  function clearNotifications() {
    entries.value = []
  }

  function dismissInfoNotifications() {
    entries.value = entries.value.filter((entry) => entry.level !== 'info')
  }

  function dismissNotificationContext(context: string) {
    entries.value = entries.value.filter((entry) => entry.context !== context)
  }

  return {
    entries,
    notify,
    dismissNotification,
    clearNotifications,
    dismissInfoNotifications,
    dismissNotificationContext,
  }
})
