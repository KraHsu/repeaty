import { computed, type Ref } from 'vue'
import { useWindowSize } from '@vueuse/core'
import { readSetting, writeSetting, type SettingsStore } from '../settings-store'
import { useResizablePane } from './useResizablePane'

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
  const maxHeight = computed(() =>
    Math.max(LOG_PANEL_MIN_HEIGHT, Math.round(viewportHeight.value * LOG_PANEL_MAX_RATIO)),
  )

  const pane = useResizablePane({
    axis: 'y',
    direction: -1,
    min: LOG_PANEL_MIN_HEIGHT,
    max: maxHeight,
    restoreMax: Infinity,
    defaultSize: LOG_PANEL_DEFAULT_HEIGHT,
    step: 16,
    scope,
    ready,
    storageKey: LOG_PANEL_HEIGHT_KEY,
    settings,
  })

  return {
    height: pane.size,
    maxHeight,
    resizing: pane.resizing,
    startResize: pane.startResize,
    moveResize: pane.moveResize,
    endResize: pane.endResize,
    cancelResize: pane.cancelResize,
    resizeWithKeyboard: pane.resizeWithKeyboard,
    resetHeight: pane.resetSize,
  }
}
