import { computed, shallowRef, type Ref } from 'vue'
import { useWindowSize } from '@vueuse/core'
import { readSetting, writeSetting, type SettingsStore } from '../settings-store'
import { useResizablePane } from '../composables/useResizablePane'

export const SIDEBAR_WIDTH_KEY = 'repeaty.sidebar.width.v1'
export const SIDEBAR_EXPANDED_WIDTH_KEY = 'repeaty.sidebar.expanded-width.v1'
export const SIDEBAR_DEFAULT_WIDTH = 56
const DEFAULT_EXPANDED_WIDTH = 208
export const SIDEBAR_MIN_WIDTH = 56
export const SIDEBAR_MAX_WIDTH = 360
const COLLAPSED_WIDTH = 160
const MIN_CONTENT_WIDTH = 400

interface SidebarLayoutOptions {
  desktop: boolean
  scope: Readonly<Ref<unknown>>
  ready: Readonly<Ref<boolean>>
  settings?: SettingsStore
}

/** Each application owns its width and active gesture; only the selected library stores preferences. */
export function useSidebarLayout({
  desktop,
  scope,
  ready,
  settings = { getItem: readSetting, setItem: writeSetting },
}: SidebarLayoutOptions) {
  const { width: viewportWidth } = useWindowSize()
  const expandedWidth = shallowRef(DEFAULT_EXPANDED_WIDTH)
  const vertical = computed(() => desktop || viewportWidth.value > 720)
  const maxWidth = computed(() =>
    Math.max(
      SIDEBAR_MIN_WIDTH,
      Math.min(SIDEBAR_MAX_WIDTH, viewportWidth.value - MIN_CONTENT_WIDTH),
    ),
  )

  const pane = useResizablePane({
    axis: 'x',
    direction: 1,
    min: SIDEBAR_MIN_WIDTH,
    max: maxWidth,
    restoreMax: SIDEBAR_MAX_WIDTH,
    defaultSize: SIDEBAR_DEFAULT_WIDTH,
    step: 8,
    enabled: vertical,
    scope,
    ready,
    storageKey: SIDEBAR_WIDTH_KEY,
    settings,
    onRestore: () => {
      expandedWidth.value = DEFAULT_EXPANDED_WIDTH
      if (!ready.value) return
      try {
        const expanded = Number(settings.getItem(SIDEBAR_EXPANDED_WIDTH_KEY))
        if (Number.isFinite(expanded) && expanded >= COLLAPSED_WIDTH) {
          expandedWidth.value = Math.min(SIDEBAR_MAX_WIDTH, Math.round(expanded))
        }
        if (pane.preferredSize.value >= COLLAPSED_WIDTH) {
          expandedWidth.value = pane.preferredSize.value
        }
      } catch {
        // Browser storage can be unavailable; the default still provides a usable layout.
      }
    },
  })

  const width = pane.size
  const collapsed = computed(() => vertical.value && width.value < COLLAPSED_WIDTH)
  const canToggle = computed(() => vertical.value && maxWidth.value >= COLLAPSED_WIDTH)

  function toggle() {
    if (!canToggle.value) return
    pane.cancel()
    if (collapsed.value) {
      // The computed width clamps the visible rail; keep the user's chosen width
      // so widening the window restores it instead of persisting a temporary cap.
      pane.preferredSize.value = expandedWidth.value
    } else {
      expandedWidth.value = pane.preferredSize.value
      if (ready.value) {
        try {
          const pending = settings.setItem(SIDEBAR_EXPANDED_WIDTH_KEY, String(expandedWidth.value))
          if (pending instanceof Promise) void pending.catch(() => {})
        } catch {
          // Collapsing remains usable when preferences cannot be saved.
        }
      }
      pane.preferredSize.value = SIDEBAR_DEFAULT_WIDTH
    }
    pane.save()
  }

  return {
    width,
    maxWidth,
    collapsed,
    canToggle,
    toggle,
    resizing: pane.resizing,
    vertical,
    startResize: pane.startResize,
    moveResize: pane.moveResize,
    endResize: pane.endResize,
    cancelResize: pane.cancelResize,
    resizeWithKeyboard: pane.resizeWithKeyboard,
    resetWidth: pane.resetSize,
  }
}
