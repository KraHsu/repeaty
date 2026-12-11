// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, h, ref } from 'vue'
import { resetNavigationPreferences, setNavigationPreference } from '../../navigation-preferences'
import AppSidebar from './AppSidebar.vue'

const context = vi.hoisted(() => ({
  application: {} as Record<string, unknown>,
  workspaceBrowser: undefined as unknown,
  workspacePendingCount: { value: 0 },
  workspaceDetectionError: { value: false },
}))
vi.mock('../context', () => ({ useApplication: () => context.application }))
vi.mock('../../edition', () => ({ desktopEdition: true }))
vi.mock('@repeaty-platform', async () => {
  const { ref } = await import('vue')
  context.workspacePendingCount = ref(0)
  context.workspaceDetectionError = ref(false)
  return {
    get WorkspaceBrowser() {
      return context.workspaceBrowser
    },
    get workspacePendingCount() {
      return context.workspacePendingCount
    },
    get workspaceDetectionError() {
      return context.workspaceDetectionError
    },
  }
})
vi.mock('@nuxt/ui/components/Button.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    default: defineComponent({
      props: ['color', 'variant', 'square', 'loading'],
      setup:
        (_, { attrs, slots }) =>
        () =>
          h('button', attrs, slots.default?.()),
    }),
  }
})
const cleanups: (() => void)[] = []
afterEach(() => {
  cleanups.splice(0).forEach((stop) => stop())
  context.workspaceBrowser = undefined
  context.workspacePendingCount.value = 0
  context.workspaceDetectionError.value = false
  resetNavigationPreferences()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('realigns the active background when a viewport change only moves links and releases its listeners', () => {
  let resized!: ResizeObserverCallback
  let nextFrame!: FrameRequestCallback
  const cancelFrame = vi.fn()
  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn((callback: FrameRequestCallback) => {
      nextFrame = callback
      return 17
    }),
  )
  vi.stubGlobal('cancelAnimationFrame', cancelFrame)
  const disconnect = vi.fn()
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: ResizeObserverCallback) {
        resized = callback
      }
      observe = vi.fn()
      unobserve = vi.fn()
      disconnect = disconnect
    },
  )
  const entry = {
    key: 'statistics',
    pluginId: 'study-statistics',
    contribution: { id: 'statistics', title: '学习统计' },
  }
  context.application = {
    library: ref({ practices: [] }),
    tab: ref('plugin-page'),
    review: ref(),
    mixed: ref(),
    modal: ref(),
    navigate: vi.fn(),
    openHistory: vi.fn(),
    pluginPages: ref([entry]),
    activePluginPage: ref(entry),
    openPluginPage: vi.fn(),
  }
  const added = vi.spyOn(window, 'addEventListener')
  const removed = vi.spyOn(window, 'removeEventListener')
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp({ render: () => h(AppSidebar, { collapsed: true, canToggle: false }) })
  app.mount(host)
  let mounted = true
  const dispose = () => {
    if (!mounted) return
    mounted = false
    app.unmount()
    host.remove()
  }
  cleanups.push(dispose)
  const target = host.querySelector<HTMLElement>('.nav-link[aria-current="page"]')!
  const background = host.querySelector<HTMLElement>('.sidebar-nav-selection')!
  let top = 348
  Object.defineProperties(target, {
    offsetLeft: { get: () => 0 },
    offsetTop: { get: () => top },
    offsetWidth: { get: () => 56 },
    offsetHeight: { get: () => 44 },
  })
  resized([], {} as ResizeObserver)
  expect(background.style.transform).toBe('translate(0px, 348px)')

  // All observed dimensions stay the same: only seven CSS gaps become 4px smaller.
  // Do not emit an observer callback or Vue update; this is the regression trigger.
  window.dispatchEvent(new Event('resize'))
  nextFrame(1)
  top = 320
  nextFrame(2)
  expect(background.style.transform).toBe('translate(0px, 320px)')
  expect(background.style.height).toBe('44px')
  top = 348
  window.dispatchEvent(new Event('resize'))
  nextFrame(3)
  nextFrame(4)
  expect(background.style.transform).toBe('translate(0px, 348px)')

  const listener = added.mock.calls.find(([type]) => type === 'resize')?.[1]
  expect(listener).toBeTypeOf('function')
  window.dispatchEvent(new Event('resize'))
  dispose()
  expect(removed).toHaveBeenCalledWith('resize', listener)
  expect(disconnect).toHaveBeenCalledOnce()
  expect(cancelFrame).toHaveBeenCalledExactlyOnceWith(17)
})

it('renders shared navigation preferences, plugin pages, and workspace pending counts from useNavigationItems', () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn()
      unobserve = vi.fn()
      disconnect = vi.fn()
    },
  )
  context.workspaceBrowser = {}
  context.workspacePendingCount.value = 4
  setNavigationPreference('hidden', ['data'])
  setNavigationPreference('order', ['settings', 'workspace', 'overview'])

  const pluginEntry = {
    key: 'review-history/page',
    pluginId: 'review-history',
    contribution: { id: 'page', title: '答题历史' },
  }
  const openPluginPage = vi.fn()
  context.application = {
    library: ref({ practices: [] }),
    tab: ref('overview'),
    review: ref(),
    mixed: ref(),
    modal: ref(),
    navigate: vi.fn(),
    openHistory: vi.fn(),
    pluginPages: ref([pluginEntry]),
    activePluginPage: ref(),
    openPluginPage,
  }

  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp({ render: () => h(AppSidebar, { collapsed: false, canToggle: true }) })
  app.mount(host)
  cleanups.push(() => {
    app.unmount()
    host.remove()
  })

  const navIds = [...host.querySelectorAll<HTMLElement>('.main-nav [data-navigation-id]')].map(
    (el) => el.dataset.navigationId,
  )
  expect(navIds.slice(0, 3)).toEqual(['settings', 'workspace', 'overview'])
  expect(navIds).not.toContain('data')
  expect(navIds).toContain('plugin:review-history/page')
  expect(host.querySelector('.workspace-nav .nav-count')?.textContent).toBe('4')

  host.querySelector<HTMLButtonElement>('[data-plugin-page="review-history/page"]')?.click()
  expect(openPluginPage).toHaveBeenCalledWith('review-history', 'page')
})
