// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref } from 'vue'
import ReaderSelectionToolbar from './ReaderSelectionToolbar.vue'

const popoverCapture = vi.hoisted(() => ({
  reference: undefined as { getBoundingClientRect(): DOMRect } | undefined,
}))

vi.mock('@nuxt/ui/components/Popover.vue', async () => {
  const { defineComponent, h, watch } = await import('vue')
  return {
    default: defineComponent({
      props: ['open', 'reference'],
      setup(props, { slots }) {
        watch(
          () => props.reference,
          (value) => {
            popoverCapture.reference = value as { getBoundingClientRect(): DOMRect } | undefined
          },
          { immediate: true },
        )
        return () => (props.open ? h('div', { 'data-testid': 'popover' }, slots.content?.()) : null)
      },
    }),
  }
})

const cleanups: (() => void)[] = []
afterEach(() => {
  cleanups.splice(0).forEach((stop) => stop())
  popoverCapture.reference = undefined
  vi.restoreAllMocks()
})

it('reuses a single hidden measurement mirror across repeated textarea measurements and cleans it up on unmount', async () => {
  const boundary = document.createElement('div')
  const area = document.createElement('textarea')
  area.value = 'Hello selection measurement mirror'
  area.setSelectionRange(6, 15)
  boundary.append(area)
  document.body.append(boundary)
  cleanups.push(() => boundary.remove())

  const selectionKey = ref('sel-1')
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp({
    render: () =>
      h(ReaderSelectionToolbar, {
        boundary,
        selectionKey: selectionKey.value,
        actions: [{ id: 'copy', title: 'Copy', run: () => {} }],
        opacity: 100,
      }),
  })
  app.mount(host)
  cleanups.push(() => {
    app.unmount()
    host.remove()
  })
  await nextTick()
  await nextTick()

  expect(popoverCapture.reference).toBeDefined()
  let now = 1000
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  const computedSpy = vi.spyOn(window, 'getComputedStyle')

  // Repeated getBoundingClientRect() calls within the same frame reuse the cached rect, mirror & styles.
  const firstRect = popoverCapture.reference!.getBoundingClientRect()
  now += 4
  const secondRect = popoverCapture.reference!.getBoundingClientRect()
  expect(secondRect).toBe(firstRect)
  expect(document.querySelectorAll('[data-selection-mirror]')).toHaveLength(1)
  expect(computedSpy).toHaveBeenCalledTimes(1)

  // Moving selection updates the mirror in place without creating another DOM mirror or re-reading styles.
  now += 32
  area.setSelectionRange(0, 5)
  popoverCapture.reference!.getBoundingClientRect()
  expect(document.querySelectorAll('[data-selection-mirror]')).toHaveLength(1)
  expect(computedSpy).toHaveBeenCalledTimes(1)

  // Unmounting removes the reusable mirror cleanly.
  app.unmount()
  expect(document.querySelectorAll('[data-selection-mirror]')).toHaveLength(0)
})
