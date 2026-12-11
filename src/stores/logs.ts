import { defineStore } from 'pinia'
import { computed, shallowRef } from 'vue'
import { t, type DisplayMessage } from '../i18n'
import { formatRawLog, type LogChannel, type LogLevel } from '../semantic-errors'

export interface LogEntry {
  id: number
  timestamp: string
  level: LogLevel
  channel: LogChannel
  summary: DisplayMessage
  raw?: string
  code?: string
  context?: string
}

export interface AppendLogInput {
  level?: LogLevel
  channel?: LogChannel
  summary: DisplayMessage
  raw?: unknown
  code?: string
  context?: string
}

export interface OpenLogOptions {
  channel?: LogChannel | 'all'
  entryId?: number
}

const MAX_LOG_ENTRIES = 500

export const useLogStore = defineStore('logs', () => {
  const entries = shallowRef<LogEntry[]>([])
  const open = shallowRef(false)
  const activeChannel = shallowRef<LogChannel | 'all'>('all')
  const activeLevel = shallowRef<LogLevel | 'all'>('all')
  const searchQuery = shallowRef('')
  const selectedId = shallowRef<number | null>(null)
  const revealTick = shallowRef(0)
  const unreadErrors = shallowRef(0)
  let nextId = 0

  const errorCount = computed(() => entries.value.filter((entry) => entry.level === 'error').length)

  function append(input: AppendLogInput): number {
    const level: LogLevel = input.level ?? 'info'
    const channel: LogChannel = input.channel ?? 'system'
    const raw = formatRawLog(input.raw)
    const entry: LogEntry = {
      id: ++nextId,
      timestamp: new Date().toISOString(),
      level,
      channel,
      summary: input.summary,
      ...(raw !== undefined ? { raw } : {}),
      ...(input.code ? { code: input.code } : {}),
      ...(input.context ? { context: input.context } : {}),
    }
    const list = entries.value
    entries.value =
      list.length >= MAX_LOG_ENTRIES
        ? [...list.slice(list.length - MAX_LOG_ENTRIES + 1), entry]
        : [...list, entry]
    if (level === 'error' && !open.value) unreadErrors.value += 1
    return entry.id
  }

  function openPanel(options: OpenLogOptions = {}) {
    if (options.entryId !== undefined) {
      const target = entries.value.find((entry) => entry.id === options.entryId)
      if (target) {
        if (options.channel !== undefined) activeChannel.value = options.channel
        else if (activeChannel.value !== 'all' && activeChannel.value !== target.channel)
          activeChannel.value = target.channel
        if (activeLevel.value !== 'all' && activeLevel.value !== target.level)
          activeLevel.value = 'all'
        searchQuery.value = ''
      }
      selectedId.value = options.entryId
      revealTick.value += 1
    } else if (options.channel !== undefined) {
      activeChannel.value = options.channel
    }
    open.value = true
    unreadErrors.value = 0
  }

  function closePanel() {
    open.value = false
  }

  function togglePanel(channel?: LogChannel | 'all') {
    if (open.value) closePanel()
    else openPanel(channel ? { channel } : {})
  }

  function setChannel(channel: LogChannel | 'all') {
    activeChannel.value = channel
  }

  function setLevel(level: LogLevel | 'all') {
    activeLevel.value = level
  }

  function setSearchQuery(query: string) {
    searchQuery.value = query
  }

  function selectEntry(id: number | null) {
    selectedId.value = id
  }

  function clear(channel: LogChannel | 'all' = 'all') {
    if (channel === 'all') {
      entries.value = []
      selectedId.value = null
      unreadErrors.value = 0
      return
    }
    entries.value = entries.value.filter((entry) => entry.channel !== channel)
    if (selectedId.value !== null && !entries.value.some((entry) => entry.id === selectedId.value))
      selectedId.value = null
    unreadErrors.value = Math.min(unreadErrors.value, errorCount.value)
  }

  function formatOutput(channel: LogChannel | 'all' = 'all'): string {
    const selected =
      channel === 'all' ? entries.value : entries.value.filter((entry) => entry.channel === channel)
    return selected
      .map((entry) => {
        const header = `[${entry.timestamp}] [${entry.level.toUpperCase()}] [${entry.channel}]${entry.code ? ` (${entry.code})` : ''} ${t(entry.summary)}`
        return entry.raw ? `${header}\n${entry.raw}` : header
      })
      .join('\n\n')
  }

  return {
    entries,
    open,
    activeChannel,
    activeLevel,
    searchQuery,
    selectedId,
    revealTick,
    unreadErrors,
    errorCount,
    append,
    openPanel,
    closePanel,
    togglePanel,
    setChannel,
    setLevel,
    setSearchQuery,
    selectEntry,
    clear,
    formatOutput,
  }
})
