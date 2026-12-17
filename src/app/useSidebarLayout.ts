import { computed, shallowRef, type Ref } from 'vue'
import { useWindowSize } from '@vueuse/core'
import { readSetting, writeSetting, type SettingsStore } from '../settings-store'
import { useResizablePane } from '../composables/useResizablePane'
import { detectWindowPlatform, usesNativeWindowControls } from './window-platform'

export const SIDEBAR_WIDTH_KEY = 'repeaty.sidebar.width.v1'
export const SIDEBAR_EXPANDED_WIDTH_KEY = 'repeaty.sidebar.expanded-width.v1'
/** Icon-rail width. */
export const SIDEBAR_DEFAULT_WIDTH = 56
export const SIDEBAR_EXPANDED_DEFAULT_WIDTH = 216
export const SIDEBAR_MIN_WIDTH = 56
/** macOS traffic lights (about 18–72px) must fit inside the rail's first row. */
export const SIDEBAR_NATIVE_CHROME_MIN_WIDTH = 76
export const SIDEBAR_MAX_WIDTH = 360
/** Windows at least this wide open with labels unless the library saved another width. */
export const SIDEBAR_WIDE_VIEWPORT = 1100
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
  const expandedWidth = shallowRef(SIDEBAR_EXPANDED_DEFAULT_WIDTH)
  const vertical = computed(() => desktop || viewportWidth.value > 720)
  const minWidth =
    desktop && usesNativeWindowControls(detectWindowPlatform())
      ? SIDEBAR_NATIVE_CHROME_MIN_WIDTH
      : SIDEBAR_MIN_WIDTH
  const railWidth = Math.max(SIDEBAR_DEFAULT_WIDTH, minWidth)
  const maxWidth = computed(() =>
    Math.max(minWidth, Math.min(SIDEBAR_MAX_WIDTH, viewportWidth.value - MIN_CONTENT_WIDTH)),
  )
  /** Without a saved width, wide windows start expanded and narrow ones as an icon rail. */
  const responsiveDefault = () =>
    viewportWidth.value >= SIDEBAR_WIDE_VIEWPORT ? expandedWidth.value : railWidth
  function hasSavedWidth() {
    if (!ready.value) return false
    try {
      const saved = settings.getItem(SIDEBAR_WIDTH_KEY)
      return saved !== null && saved.trim() !== '' && Number.isFinite(Number(saved))
    } catch {
      return false
    }
  }

  // The pane restores synchronously while it is created, before `pane` is assigned.
  let created: ReturnType<typeof useResizablePane> | undefined
  function applyRestoredWidth(preferred: { value: number }) {
    if (ready.value && preferred.value >= COLLAPSED_WIDTH) expandedWidth.value = preferred.value
    // A saved width (including a deliberately collapsed rail) always wins. The responsive
    // default is not persisted until the user resizes or toggles the sidebar.
    if (!hasSavedWidth()) preferred.value = responsiveDefault()
  }
  const pane = useResizablePane({
    axis: 'x',
    direction: 1,
    min: minWidth,
    max: maxWidth,
    restoreMax: SIDEBAR_MAX_WIDTH,
    defaultSize: railWidth,
    step: 8,
    enabled: vertical,
    scope,
    ready,
    storageKey: SIDEBAR_WIDTH_KEY,
    settings,
    onRestore: () => {
      expandedWidth.value = SIDEBAR_EXPANDED_DEFAULT_WIDTH
      if (ready.value) {
        try {
          const expanded = Number(settings.getItem(SIDEBAR_EXPANDED_WIDTH_KEY))
          if (Number.isFinite(expanded) && expanded >= COLLAPSED_WIDTH) {
            expandedWidth.value = Math.min(SIDEBAR_MAX_WIDTH, Math.round(expanded))
          }
        } catch {
          // Browser storage can be unavailable; the default still provides a usable layout.
        }
      }
      if (created) applyRestoredWidth(created.preferredSize)
    },
  })
  created = pane
  applyRestoredWidth(pane.preferredSize)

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
      pane.preferredSize.value = railWidth
    }
    pane.save()
  }

  /** Double-clicking the separator returns to the default for the current window width. */
  function resetWidth() {
    if (!vertical.value) return
    pane.cancel()
    expandedWidth.value = SIDEBAR_EXPANDED_DEFAULT_WIDTH
    pane.preferredSize.value = responsiveDefault()
    pane.save()
  }

  return {
    width,
    minWidth,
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
    resetWidth,
  }
}
