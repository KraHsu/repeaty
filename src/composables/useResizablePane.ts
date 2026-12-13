import {
  computed,
  onScopeDispose,
  shallowRef,
  toRef,
  toValue,
  watch,
  type MaybeRefOrGetter,
  type Ref,
} from 'vue'
import { readSetting, writeSetting, type SettingsStore } from '../settings-store'

export interface ResizablePaneOptions {
  /** Axis for pointer drag and arrow-key resizing. */
  axis: 'x' | 'y'
  /** +1 when dragging in the positive axis direction grows the pane; -1 when it shrinks it. */
  direction?: 1 | -1
  min: MaybeRefOrGetter<number>
  max: MaybeRefOrGetter<number>
  /** Optional upper bound applied when restoring persisted sizes before viewport clamping. */
  restoreMax?: MaybeRefOrGetter<number>
  defaultSize: number
  step?: number
  /** Disable pointer & keyboard gestures; turning false cancels any in-progress drag. */
  enabled?: MaybeRefOrGetter<boolean>
  /** Reactive workspace scope/readiness signals that reset & re-hydrate from storage. */
  scope?: Readonly<Ref<unknown>>
  ready?: Readonly<Ref<boolean>>
  /** Single-value settings-store key (omit to manage persistence externally via onCommit/onRestore). */
  storageKey?: string
  settings?: SettingsStore
  /** Called whenever a drag commits a changed value, keyboard resize commits, or reset runs. */
  onCommit?: (value: number) => void
  /** Called during restore right after resetting defaults and reading storageKey (if set). */
  onRestore?: () => void
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/**
 * Shared pointer-capture drag, keyboard resize, clamping, and settings-store persistence
 * for resizable application panes.
 */
export function useResizablePane(options: ResizablePaneOptions) {
  const settings: SettingsStore = options.settings ?? {
    getItem: readSetting,
    setItem: writeSetting,
  }
  const {
    axis,
    direction = 1,
    defaultSize,
    step = 8,
    scope,
    ready,
    storageKey,
    onCommit,
    onRestore,
  } = options

  const preferredSize = shallowRef(defaultSize)
  const resizing = shallowRef(false)
  const minValue = computed(() => toValue(options.min))
  const maxValue = computed(() => Math.max(minValue.value, toValue(options.max)))
  const size = computed(() => clamp(preferredSize.value, minValue.value, maxValue.value))

  let gesture:
    | {
        pointerId: number
        element: HTMLElement
        origin: number
        startSize: number
        preferredSize: number
      }
    | undefined

  function isEnabled(): boolean {
    return options.enabled === undefined ? true : Boolean(toValue(options.enabled))
  }

  function canPersist(): boolean {
    return ready ? ready.value : true
  }

  function save() {
    if (storageKey && canPersist()) {
      try {
        const pending = settings.setItem(storageKey, String(preferredSize.value))
        if (pending instanceof Promise) void pending.catch(() => {})
      } catch {
        // Storage failures must not interrupt active layout or pointer cleanup.
      }
    }
    onCommit?.(preferredSize.value)
  }

  function finish(commit: boolean) {
    const previous = gesture
    if (!previous) return
    gesture = undefined
    resizing.value = false
    if (!commit) preferredSize.value = previous.preferredSize
    try {
      previous.element.releasePointerCapture(previous.pointerId)
    } catch {
      // Capture may already have been released by cancellation or element removal.
    }
    if (commit && preferredSize.value !== previous.preferredSize) save()
  }

  function cancel() {
    finish(false)
  }

  function restore() {
    finish(false)
    preferredSize.value = defaultSize
    if (storageKey && canPersist()) {
      try {
        const saved = settings.getItem(storageKey)
        const value = saved === null || saved.trim() === '' ? NaN : Number(saved)
        if (Number.isFinite(value)) {
          const upper =
            options.restoreMax !== undefined ? toValue(options.restoreMax) : maxValue.value
          preferredSize.value = clamp(Math.round(value), minValue.value, upper)
        }
      } catch {
        // Unavailable or malformed storage keeps the default layout usable.
      }
    }
    onRestore?.()
  }

  function startResize(event: PointerEvent) {
    if (!isEnabled() || gesture || event.button !== 0 || !event.isPrimary) return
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
      origin: axis === 'x' ? event.clientX : event.clientY,
      startSize: size.value,
      preferredSize: preferredSize.value,
    }
    resizing.value = true
  }

  function moveResize(event: PointerEvent) {
    if (gesture?.pointerId !== event.pointerId) return
    const coord = axis === 'x' ? event.clientX : event.clientY
    const delta = (coord - gesture.origin) * direction
    preferredSize.value = clamp(
      Math.round(gesture.startSize + delta),
      minValue.value,
      maxValue.value,
    )
  }

  function endResize(event: PointerEvent) {
    if (gesture?.pointerId === event.pointerId) finish(true)
  }

  function cancelResize(event: PointerEvent) {
    if (gesture?.pointerId === event.pointerId) finish(false)
  }

  function resizeWithKeyboard(event: KeyboardEvent) {
    if (!isEnabled() || gesture) return
    const targets: Partial<Record<string, number>> =
      axis === 'x'
        ? {
            ArrowLeft: size.value - step * direction,
            ArrowRight: size.value + step * direction,
            Home: minValue.value,
            End: maxValue.value,
          }
        : {
            ArrowUp: size.value - step * direction,
            ArrowDown: size.value + step * direction,
            Home: minValue.value,
            End: maxValue.value,
          }
    const next = targets[event.key]
    if (next === undefined) return
    event.preventDefault()
    preferredSize.value = clamp(Math.round(next), minValue.value, maxValue.value)
    save()
  }

  function resetSize() {
    if (!isEnabled()) return
    finish(false)
    preferredSize.value = defaultSize
    save()
  }

  if (scope || ready) {
    watch([() => scope?.value, () => ready?.value], restore, { immediate: true, flush: 'sync' })
  } else {
    restore()
  }

  if (options.enabled !== undefined) {
    watch(toRef(options.enabled), (enabled) => {
      if (!enabled) finish(false)
    })
  }

  onScopeDispose(() => finish(false))

  return {
    size,
    preferredSize,
    min: minValue,
    max: maxValue,
    resizing,
    startResize,
    moveResize,
    endResize,
    cancelResize,
    resizeWithKeyboard,
    resetSize,
    save,
    cancel,
    restore,
  }
}
