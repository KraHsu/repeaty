import { readonly } from 'vue'
import { getActivePinia, storeToRefs, type Pinia } from 'pinia'
import { useLogStore } from './stores/logs'

export type { LogEntry, AppendLogInput, OpenLogOptions } from './stores/logs'
export { LOG_CHANNELS, LOG_LEVELS, type LogChannel, type LogLevel } from './semantic-errors'

export function useLogs(pinia?: Pinia) {
  const store = useLogStore(pinia)
  const refs = storeToRefs(store)
  return {
    entries: readonly(refs.entries),
    open: readonly(refs.open),
    activeChannel: readonly(refs.activeChannel),
    activeLevel: readonly(refs.activeLevel),
    searchQuery: readonly(refs.searchQuery),
    selectedId: readonly(refs.selectedId),
    revealTick: readonly(refs.revealTick),
    unreadErrors: readonly(refs.unreadErrors),
    errorCount: readonly(refs.errorCount),
    appendLog: store.append,
    openLogPanel: store.openPanel,
    closeLogPanel: store.closePanel,
    toggleLogPanel: store.togglePanel,
    setLogChannel: store.setChannel,
    setLogLevel: store.setLevel,
    setLogSearchQuery: store.setSearchQuery,
    selectLogEntry: store.selectEntry,
    clearLogs: store.clear,
    formatLogOutput: store.formatOutput,
  }
}

/** Safe accessor for components mounted standalone in unit tests without a Pinia instance. */
export function useOptionalLogs(pinia?: Pinia) {
  if (!pinia && !getActivePinia()) return undefined
  return useLogs(pinia)
}
