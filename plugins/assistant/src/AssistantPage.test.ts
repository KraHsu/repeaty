// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick } from 'vue'
import { automation, pluginData } from '../test/plugin-api'
import AssistantPage from './AssistantPage.vue'
import { SessionStore } from './store'

vi.mock('./bridge', () => ({
  profiles: { list: vi.fn(async () => []) },
  provider: { complete: vi.fn() },
}))

const data = new Map<string, unknown>()
const disposers: (() => void)[] = []

beforeEach(() => {
  data.clear()
  automation.revoke.mockReset()
  pluginData.get.mockImplementation(async (id: string) => structuredClone(data.get(id)))
  pluginData.set.mockImplementation(async (id: string, value: unknown) => {
    if (value === undefined) data.delete(id)
    else data.set(id, structuredClone(value))
  })
})

afterEach(() => {
  disposers.splice(0).forEach((fn) => fn())
  vi.clearAllMocks()
})

async function flush() {
  for (let index = 0; index < 12; index++) {
    await Promise.resolve()
    await nextTick()
  }
}

function mountPage() {
  const container = document.createElement('div')
  document.body.append(container)
  const app = createApp({ render: () => h(AssistantPage, { workspaceScope: 'scope-1' }) })
  app.mount(container)
  disposers.push(() => {
    app.unmount()
    container.remove()
  })
  return { container, unmount: () => app.unmount() }
}

describe('AssistantPage lifecycle', () => {
  it('does not throw during unmount when automation.revoke fails on plugin disable or workspace switch', async () => {
    const { unmount } = mountPage()
    await flush()
    automation.revoke.mockImplementation(() => {
      throw new Error('插件已卸载或学习库已切换。')
    })
    expect(() => unmount()).not.toThrow()
  })

  it('guards create() with openSequence so a concurrent open() is never overwritten by a stale create()', async () => {
    const store = new SessionStore({
      get: (id) => pluginData.get(id),
      set: (id, value) => pluginData.set(id, value),
    })
    const first = store.create('', '第一段对话')
    const second = store.create('', '第二段对话')
    await store.save(second)
    await store.save(first)

    const { container } = mountPage()
    await flush()
    expect(container.querySelector('.assistant-conversation')?.getAttribute('aria-label')).toBe(
      '第一段对话',
    )

    let releaseFirstSave!: () => void
    let blocked = true
    const originalSet = pluginData.set.getMockImplementation()!
    pluginData.set.mockImplementation(async (id: string, value: unknown) => {
      if (blocked && id === `thread-${first.id}`) {
        blocked = false
        await new Promise<void>((resolve) => {
          releaseFirstSave = resolve
        })
      }
      return originalSet(id, value)
    })

    const newButton = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('新建对话'),
    )!
    const secondButton = [...container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('第二段对话'),
    )!
    newButton.click()
    await vi.waitFor(() => expect(releaseFirstSave).toBeTypeOf('function'))
    secondButton.click()
    releaseFirstSave()
    await vi.waitFor(() =>
      expect(container.querySelector('.assistant-conversation')?.getAttribute('aria-label')).toBe(
        '第二段对话',
      ),
    )
    await flush()
    expect(container.querySelector('.assistant-conversation')?.getAttribute('aria-label')).toBe(
      '第二段对话',
    )
  })
})
