import { onScopeDispose, ref, shallowReactive, watch } from 'vue'
import type { useLibrary } from './useLibrary'
import type { ReadingUpdate } from '../core/source-data'
import { sameReadingPosition } from '../core/sources'
import type { DisplayMessage } from '../i18n'

type Pending = { update: ReadingUpdate; at: Date; token: number; error?: DisplayMessage }
export function useReadingProgress(workspace: ReturnType<typeof useLibrary>) {
  const pending = shallowReactive(new Map<string, Pending>())
  const savingId = ref('')
  let activeSave: Promise<void> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let token = 0,
    epoch = 0,
    disposed = false,
    holds = 0
  function record(update: ReadingUpdate, immediately = false) {
    if (!workspace.ready.value || update.scope !== workspace.scope.value) return
    const source = workspace.library.value.sources.find(
      (source) => source.id === update.sourceId && source.mediaId === update.mediaId,
    )
    if (
      !source ||
      (!immediately &&
        sameReadingPosition(
          pending.get(source.id)?.update.position ?? source.reading,
          update.position,
        ))
    )
      return
    const { offset, fraction, view, locator } = update.position
    pending.set(source.id, {
      update: {
        sourceId: update.sourceId,
        mediaId: update.mediaId,
        scope: update.scope,
        position: {
          offset,
          fraction,
          view,
          ...(locator ? { locator: JSON.parse(JSON.stringify(locator)) } : {}),
        },
      },
      at: new Date(),
      token: ++token,
    })
    clearTimeout(timer)
    timer = undefined
    if (immediately) void flush()
    else
      timer = setTimeout(() => {
        timer = undefined
        void flush()
      }, 700)
  }
  async function flush() {
    if (!workspace.ready.value || disposed || holds) return
    const generation = epoch
    while (generation === epoch && !disposed && !holds && workspace.ready.value) {
      if (activeSave) {
        const running = activeSave
        try {
          await running
        } catch {
          // Waiter exits on failure; the owner recorded entry.error for explicit retry.
          return
        }
        continue
      }
      if (savingId.value || workspace.busy.value || pending.size === 0) return
      clearTimeout(timer)
      timer = undefined
      const entry = pending.values().next().value!
      savingId.value = entry.update.sourceId
      let save: Promise<void> | undefined
      try {
        save = workspace.saveSourceReading(entry.update, entry.at)
        activeSave = save
        await save
        if (generation === epoch && pending.get(entry.update.sourceId)?.token === entry.token)
          pending.delete(entry.update.sourceId)
      } catch (error) {
        if (generation === epoch && pending.get(entry.update.sourceId)?.token === entry.token) {
          pending.set(entry.update.sourceId, { ...entry, error: error as Error })
          return
        }
      } finally {
        if (save && activeSave === save) activeSave = undefined
        if (generation === epoch) savingId.value = ''
      }
    }
  }
  watch(
    () => workspace.busy.value,
    (busy) => {
      if (
        !busy &&
        !holds &&
        !timer &&
        pending.size > 0 &&
        ![...pending.values()].some((entry) => entry.error)
      )
        timer = setTimeout(() => {
          // Let the completed operation clear stale work after a restore.
          timer = undefined
          void flush()
        }, 0)
    },
  )
  function clear() {
    epoch++
    holds = 0
    clearTimeout(timer)
    timer = undefined
    pending.clear()
    savingId.value = ''
    activeSave = undefined
  }
  watch(() => workspace.scope.value, clear, { flush: 'sync' })
  watch(
    () => workspace.library.value.sources,
    (sources) => {
      for (const [id, entry] of pending)
        if (!sources.some((source) => source.id === id && source.mediaId === entry.update.mediaId))
          pending.delete(id)
    },
    { flush: 'sync' },
  )
  onScopeDispose(() => {
    disposed = true
    epoch++
    clearTimeout(timer)
    pending.clear()
  })
  function acknowledge(sourceId: string, token: number | undefined) {
    if (token !== undefined && pending.get(sourceId)?.token === token) pending.delete(sourceId)
  }
  // Explicit position/arrangement writes own the pending position while a dialog or action is active.
  function hold() {
    const generation = epoch
    holds++
    clearTimeout(timer)
    timer = undefined
    let released = false
    return () => {
      if (released) return
      released = true
      if (generation !== epoch) return
      holds--
      if (
        !holds &&
        !disposed &&
        pending.size &&
        ![...pending.values()].some((entry) => entry.error)
      )
        timer = setTimeout(() => {
          timer = undefined
          void flush()
        }, 0)
    }
  }
  // Acquire before awaiting: a command must neither race an in-flight position
  // transaction nor allow the next debounce to invalidate its captured revision.
  async function holdForAction() {
    const generation = epoch,
      release = hold()
    try {
      await activeSave
      if (disposed || generation !== epoch) throw new Error('学习库已变化，请重新操作。')
      return release
    } catch (error) {
      release()
      throw error
    }
  }
  return { record, flush, clear, acknowledge, hold, holdForAction, pending, savingId }
}
export type ReadingProgress = ReturnType<typeof useReadingProgress>
