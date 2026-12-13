import { defineComponent, h, ref } from 'vue'
import { vi } from 'vitest'

const passthrough = (tag: string) =>
  defineComponent({
    inheritAttrs: false,
    setup(_, { attrs, slots }) {
      return () => h(tag, attrs, [slots.actions?.(), slots.default?.()])
    },
  })

export const locale = ref('zh-CN')
export const AppPage = passthrough('div')
export const UiButton = passthrough('button')
export const UiCheckbox = passthrough('input')
export const UiInput = passthrough('input')
export const UiNotice = passthrough('aside')
export const UiSelect = passthrough('select')
export const UiStatus = passthrough('span')
export const UiTextarea = passthrough('textarea')
export const SettingField = passthrough('div')
export const automation = {
  revoke: vi.fn(),
  context: vi.fn(() => ({ sources: [], folders: [] })),
  authorize: vi.fn(async () => ({})),
  query: vi.fn(async () => ({})),
  preview: vi.fn(async () => ({})),
  apply: vi.fn(async () => ({})),
}
export const pluginData = {
  get: vi.fn(async (_id: string, _scope?: string): Promise<unknown> => undefined),
  set: vi.fn(async (_id: string, _value: unknown, _scope?: string) => {}),
}
export const pluginFiles = {
  read: vi.fn(async (_path: string): Promise<string | null> => null),
  write: vi.fn(async (_path: string, _value: string) => {}),
}
export const readSetting = vi.fn((_key: string): string | null => null)
export const nativePlugin = vi.fn(
  async (_operation: string, _payload: unknown): Promise<unknown> => undefined,
)
export const network = {
  authorize: vi.fn(async (_origin: string) => {}),
  request: vi.fn(async (_input: unknown, _signal?: AbortSignal): Promise<unknown> => undefined),
}
