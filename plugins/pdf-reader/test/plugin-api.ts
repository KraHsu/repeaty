import { defineComponent, h } from 'vue'
import { vi } from 'vitest'

const passthrough = (tag: string) =>
  defineComponent({
    inheritAttrs: false,
    setup(_, { attrs, slots }) {
      return () => h(tag, attrs, slots.default?.())
    },
  })

export const UiButton = passthrough('button')
export const UiInput = passthrough('input')
export const UiSelect = passthrough('select')
export const UiNotice = passthrough('aside')
export const materials = { list: vi.fn(async () => []) }
export const pluginData = {
  get: vi.fn(async (): Promise<unknown> => undefined),
  set: vi.fn(async () => {}),
}
export const resources = {
  read: vi.fn(),
  createScope: vi.fn(() => {
    const controller = new AbortController()
    const cleanups: (() => void)[] = []
    return {
      signal: controller.signal,
      onCleanup: (fn: () => void) => cleanups.push(fn),
      dispose: () => {
        if (controller.signal.aborted) return
        controller.abort()
        cleanups.splice(0).forEach((fn) => fn())
      },
    }
  }),
}
