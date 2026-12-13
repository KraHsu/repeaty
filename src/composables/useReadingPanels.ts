import { computed, shallowRef, watch, type Ref } from 'vue'
import { readSetting, writeSetting } from '../settings-store'
import { useResizablePane } from './useResizablePane'

const key = 'repeaty.reading-panels.v1'
const LEFT_DEFAULT = 224
const RIGHT_DEFAULT = 260
const PANEL_MIN = 180
const LEFT_MAX = 320
const RIGHT_MAX = 380

export function useReadingPanels(scope: Readonly<Ref<string>>) {
  const contextVisible = shallowRef(true)
  const organization = shallowRef<'list' | 'tree'>('list')

  const bound = (value: number, side: 'left' | 'right') =>
    Math.round(Math.max(PANEL_MIN, Math.min(side === 'left' ? LEFT_MAX : RIGHT_MAX, value)))

  function save() {
    try {
      writeSetting(
        key,
        JSON.stringify({
          left: leftPane.size.value,
          right: rightPane.size.value,
          contextOpen: contextVisible.value,
          organizationView: organization.value,
        }),
      )
    } catch {
      /* Layout remains usable without preference storage. */
    }
  }

  const leftPane = useResizablePane({
    axis: 'x',
    direction: 1,
    min: PANEL_MIN,
    max: LEFT_MAX,
    defaultSize: LEFT_DEFAULT,
    step: 8,
    onCommit: save,
  })
  const rightPane = useResizablePane({
    axis: 'x',
    direction: -1,
    min: PANEL_MIN,
    max: RIGHT_MAX,
    defaultSize: RIGHT_DEFAULT,
    step: 8,
    onCommit: save,
  })

  function start(event: PointerEvent, side: 'left' | 'right') {
    if (leftPane.resizing.value || rightPane.resizing.value) return
    ;(side === 'left' ? leftPane : rightPane).startResize(event)
  }

  function move(event: PointerEvent) {
    leftPane.moveResize(event)
    rightPane.moveResize(event)
  }

  function end(event: PointerEvent) {
    leftPane.endResize(event)
    rightPane.endResize(event)
  }

  function cancel(event: PointerEvent) {
    leftPane.cancelResize(event)
    rightPane.cancelResize(event)
  }

  function keyboard(event: KeyboardEvent, side: 'left' | 'right') {
    if (leftPane.resizing.value || rightPane.resizing.value) return
    ;(side === 'left' ? leftPane : rightPane).resizeWithKeyboard(event)
  }

  watch(
    scope,
    () => {
      leftPane.cancel()
      rightPane.cancel()
      leftPane.preferredSize.value = LEFT_DEFAULT
      rightPane.preferredSize.value = RIGHT_DEFAULT
      contextVisible.value = true
      organization.value = 'list'
      try {
        const stored = JSON.parse(readSetting(key) ?? '{}')
        if (Number.isFinite(stored.left)) leftPane.preferredSize.value = bound(stored.left, 'left')
        if (Number.isFinite(stored.right))
          rightPane.preferredSize.value = bound(stored.right, 'right')
        if (typeof stored.contextOpen === 'boolean') contextVisible.value = stored.contextOpen
        if (stored.organizationView === 'tree') organization.value = 'tree'
      } catch {
        /* Invalid saved geometry uses the default. */
      }
    },
    { immediate: true, flush: 'sync' },
  )

  return {
    left: leftPane.size,
    right: rightPane.size,
    contextOpen: computed({
      get: () => contextVisible.value,
      set: (value: boolean) => {
        contextVisible.value = value
        save()
      },
    }),
    organizationView: computed({
      get: () => organization.value,
      set: (value: 'list' | 'tree') => {
        organization.value = value
        save()
      },
    }),
    style: computed(() => ({
      '--reading-list-width': `${leftPane.size.value}px`,
      '--reading-context-width': `${rightPane.size.value}px`,
    })),
    start,
    move,
    end,
    cancel,
    keyboard,
  }
}
