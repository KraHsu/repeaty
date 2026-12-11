import { computed, onScopeDispose, shallowRef, watch, type Ref } from 'vue'
import { useWindowSize } from '@vueuse/core'
import { readSetting, writeSetting, type SettingsStore } from '../settings-store'

export const LOG_PANEL_HEIGHT_KEY = 'repeaty.logPanel.height.v1'
export const LOG_PANEL_MIN_HEIGHT = 160
export const LOG_PANEL_DEFAULT_HEIGHT = 260
const LOG_PANEL_MAX_RATIO = 0.65

interface LogPanelLayoutOptions {
  scope?: Readonly<Ref<unknown>>
  ready?: Readonly<Ref<boolean>>
  settings?: SettingsStore
}

/** Owns the docked Output Log panel height and vertical resize gesture. */
export function useLogPanelLayout({
  scope,
  ready,
  settings = { getItem: readSetting, setItem: writeSetting },
}: LogPanelLayoutOptions = {}) {
  const { height: viewportHeight } = useWindowSize()
  const preferredHeight = shallowRef(LOG_PANEL_DEFAULT_HEIGHT)
  const resizing = shallowRef(false)
  const maxHeight = computed(() =>
    Math.max(LOG_PANEL_MIN_HEIGHT, Math.round(viewportHeight.value * LOG_PANEL_MAX_RATIO)),
  )
  const height = computed(() =>
    Math.min(maxHeight.value, Math.max(LOG_PANEL_MIN_HEIGHT, preferredHeight.value)),
  )

  let gesture:
    | {
        pointerId: number
        element: HTMLElement
        y: number
        height: number
        preferredHeight: number
      }
    | undefined

  function canPersist() {
    return ready ? ready.value : true
  }

  function save() {
    if (!canPersist()) return
    try {
      const pending = settings.setItem(LOG_PANEL_HEIGHT_KEY, String(preferredHeight.value))
      if (pending instanceof Promise) void pending.catch(() => {})
    } catch {
      // A storage failure must not disrupt active resizing or cleanup.
    }
  }

  function finish(commit: boolean) {
    const previous = gesture
    if (!previous) return
    gesture = undefined
    resizing.value = false
    if (!commit) preferredHeight.value = previous.preferredHeight
    try {
      previous.element.releasePointerCapture(previous.pointerId)
    } catch {
      // Capture may already have been released.
    }
    if (commit && preferredHeight.value !== previous.preferredHeight) save()
  }

  function restore() {
    finish(false)
    preferredHeight.value = LOG_PANEL_DEFAULT_HEIGHT
    if (!canPersist()) return
    try {
      const saved = settings.getItem(LOG_PANEL_HEIGHT_KEY)
      const value = saved === null || saved.trim() === '' ? NaN : Number(saved)
      if (Number.isFinite(value)) {
        preferredHeight.value = Math.max(LOG_PANEL_MIN_HEIGHT, Math.round(value))
      }
    } catch {
      // Default height stays usable when storage is unavailable.
    }
  }

  function startResize(event: PointerEvent) {
    if (gesture || event.button !== 0 || !event.isPrimary) return
    const element = event.currentTarget as HTMLElement
    try {
      element.setPointerCapture(event.pointerId)
    } catch {
      return
    }
    event.preventDefault()
    element.focus({ preventScroll: true })
    gesture = {
      pointerId: event.pointerId,
      element,
      y: event.clientY,
      height: height.value,
      preferredHeight: preferredHeight.value,
    }
    resizing.value = true
  }

  function moveResize(event: PointerEvent) {
    if (gesture?.pointerId !== event.pointerId) return
    preferredHeight.value = Math.min(
      maxHeight.value,
      Math.max(LOG_PANEL_MIN_HEIGHT, Math.round(gesture.height + (gesture.y - event.clientY))),
    )
  }

  function endResize(event: PointerEvent) {
    if (gesture?.pointerId === event.pointerId) finish(true)
  }

  function cancelResize(event: PointerEvent) {
    if (gesture?.pointerId === event.pointerId) finish(false)
  }

  function resizeWithKeyboard(event: KeyboardEvent) {
    if (gesture) return
    const targets: Partial<Record<string, number>> = {
      ArrowUp: height.value + 16,
      ArrowDown: height.value - 16,
      Home: LOG_PANEL_MIN_HEIGHT,
      End: maxHeight.value,
    }
    const next = targets[event.key]
    if (next === undefined) return
    event.preventDefault()
    preferredHeight.value = Math.min(maxHeight.value, Math.max(LOG_PANEL_MIN_HEIGHT, next))
    save()
  }

  function resetHeight() {
    finish(false)
    preferredHeight.value = LOG_PANEL_DEFAULT_HEIGHT
    save()
  }

  if (scope || ready) {
    watch([() => scope?.value, () => ready?.value], restore, { immediate: true, flush: 'sync' })
  } else {
    restore()
  }
  onScopeDispose(() => finish(false))

  return {
    height,
    maxHeight,
    resizing,
    startResize,
    moveResize,
    endResize,
    cancelResize,
    resizeWithKeyboard,
    resetHeight,
  }
}
