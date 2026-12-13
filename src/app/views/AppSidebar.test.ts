// @vitest-environment happy-dom
import { createPinia, disposePinia } from 'pinia'
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref } from 'vue'
import { resetNavigationPreferences, setNavigationPreference } from '../../navigation-preferences'
import { useNotifications } from '../../notifications'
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
vi.mock('@nuxt/ui/components/Popover.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return {
    default: defineComponent({
      props: ['open'],
      emits: ['update:open'],
      setup(props, { slots, emit }) {
        return () =>
          h('div', { 'data-mock-popover': '' }, [
            h(
              'div',
              {
                onClick: () => emit('update:open', !props.open),
              },
              slots.default?.(),
            ),
            props.open ? h('div', { 'data-mock-popover-content': '' }, slots.content?.()) : null,
          ])
      },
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

it('repositions the sidebar selection when the 720px breakpoint media query flips after resize', () => {
  const frames: FrameRequestCallback[] = []
  let nextId = 31
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    frames.push(callback)
    return nextId++
  })
  vi.stubGlobal('cancelAnimationFrame', vi.fn())
  let mediaListener: (() => void) | undefined
  const removeMedia = vi.fn()
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: (_type: string, cb: () => void) => {
      if (query === '(max-width: 720px)') mediaListener = cb
    },
    removeEventListener: removeMedia,
  }))
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn()
      unobserve = vi.fn()
      disconnect = vi.fn()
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
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp({ render: () => h(AppSidebar, { collapsed: true, canToggle: false }) })
  app.mount(host)
  cleanups.push(() => {
    app.unmount()
    host.remove()
  })
  const target = host.querySelector<HTMLElement>('.nav-link[aria-current="page"]')!
  const background = host.querySelector<HTMLElement>('.sidebar-nav-selection')!
  let top = 215
  Object.defineProperties(target, {
    offsetLeft: { get: () => 0 },
    offsetTop: { get: () => top },
    offsetWidth: { get: () => 40 },
    offsetHeight: { get: () => 40 },
  })

  expect(mediaListener).toBeTypeOf('function')
  top = 225
  mediaListener!()
  while (frames.length) frames.shift()!(16)
  expect(background.style.transform).toBe('translate(0px, 225px)')

  app.unmount()
  host.remove()
  expect(removeMedia).toHaveBeenCalledWith('change', mediaListener)
})

it('preserves 3 section headings under custom order, shows workspace and sync badges, and routes pending clicks', () => {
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
  setNavigationPreference('order', ['cards', 'overview', 'help', 'settings'])

  const pluginEntry = {
    key: 'review-history/page',
    pluginId: 'review-history',
    contribution: { id: 'page', title: '答题历史' },
  }
  const openPluginPage = vi.fn()
  const openWorkspacePending = vi.fn()
  const attention = ref({
    items: [],
    count: 2,
    syncing: false,
    visible: true,
    tone: 'warning' as const,
    workspacePendingCount: 4,
    hasWorkspaceDetectionError: false,
    syncPendingCount: 0,
    syncUnresolvedConflictCount: 2,
    syncHasConflicts: true,
    syncHasError: false,
    hasAutoBackupError: false,
    mobileBadgeCount: 6,
    hasMobileBadgeError: true,
  })
  context.application = {
    library: ref({ practices: [] }),
    tab: ref('overview'),
    review: ref(),
    mixed: ref(),
    modal: ref(),
    navigate: vi.fn(),
    openWorkspacePending,
    openHistory: vi.fn(),
    pluginPages: ref([pluginEntry]),
    activePluginPage: ref(),
    openPluginPage,
    attention,
  }

  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp({ render: () => h(AppSidebar, { collapsed: false, canToggle: true }) })
  app.mount(host)
  cleanups.push(() => {
    app.unmount()
    host.remove()
  })

  const headings = [...host.querySelectorAll('.sidebar-group-heading')].map((el) =>
    el.textContent?.trim(),
  )
  expect(headings).toEqual(['学习', '资料库', '系统'])

  const navIds = [...host.querySelectorAll<HTMLElement>('.main-nav [data-navigation-id]')].map(
    (el) => el.dataset.navigationId,
  )
  expect(navIds.slice(0, 2)).toEqual(['cards', 'overview'])
  expect(navIds).not.toContain('data')
  expect(navIds).toContain('plugin:review-history/page')
  // Shortcuts moved from the navigation list into the footer Help popover.
  expect(navIds).not.toContain('help')

  expect(host.querySelector('.workspace-nav .nav-count')?.textContent).toBe('4')
  expect(host.querySelector('.settings-nav .nav-count')?.textContent).toBe('!')
  expect(host.querySelector('.settings-nav')?.getAttribute('aria-description')).toBe(
    '2 处同步冲突需要选择',
  )

  host.querySelector<HTMLButtonElement>('.workspace-nav')?.click()
  expect(openWorkspacePending).toHaveBeenCalledOnce()

  host.querySelector<HTMLButtonElement>('[data-plugin-page="review-history/page"]')?.click()
  expect(openPluginPage).toHaveBeenCalledWith('review-history', 'page')
})

it('renders the Library Switcher Capsule with recent libraries and Manage libraries action', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn()
      unobserve = vi.fn()
      disconnect = vi.fn()
    },
  )
  context.workspaceBrowser = {}
  const openRecent = vi.fn()
  const navigate = vi.fn()
  context.application = {
    library: ref({ practices: [] }),
    tab: ref('overview'),
    review: ref(),
    mixed: ref(),
    modal: ref(),
    navigate,
    openHistory: vi.fn(),
    pluginPages: ref([]),
    activePluginPage: ref(),
    openPluginPage: vi.fn(),
    activeLibraryName: ref('英语单词库'),
    activeLibraryPath: ref('/home/user/english-deck'),
    activeLibraryId: ref('ws-1'),
    recentLibraries: ref([
      { id: 'ws-1', name: '英语单词库', path: '/home/user/english-deck', open: vi.fn() },
      { id: 'ws-2', name: '计算机基础', path: '/home/user/cs-notes', open: openRecent },
    ]),
  }

  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp({ render: () => h(AppSidebar, { collapsed: false, canToggle: true }) })
  app.mount(host)
  cleanups.push(() => {
    app.unmount()
    host.remove()
  })

  const trigger = host.querySelector<HTMLButtonElement>('.sidebar-library-trigger')!
  expect(trigger).not.toBeNull()
  expect(trigger.textContent).toContain('英语单词库')
  expect(trigger.getAttribute('aria-label')).toBe('切换学习库：英语单词库')

  trigger.click()
  await nextTick()
  const panel = host.querySelector('.sidebar-library-panel')!
  expect(panel).not.toBeNull()
  expect(panel.textContent).toContain('计算机基础')

  const recentButtons = [...panel.querySelectorAll<HTMLButtonElement>('.sidebar-library-item')]
  recentButtons[1]!.click()
  await nextTick()
  expect(openRecent).toHaveBeenCalledOnce()

  trigger.click()
  await nextTick()
  host.querySelector<HTMLButtonElement>('.sidebar-library-manage')!.click()
  await nextTick()
  expect(navigate).toHaveBeenCalledWith('workspace')
})

it('catches recent-library switch failures and reports them via workspace notifications', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn()
      unobserve = vi.fn()
      disconnect = vi.fn()
    },
  )
  context.workspaceBrowser = {}
  const pinia = createPinia()
  const openFailed = vi.fn(async () => {
    throw new Error('找不到该工作目录')
  })
  context.application = {
    library: ref({ practices: [] }),
    tab: ref('overview'),
    review: ref(),
    mixed: ref(),
    modal: ref(),
    navigate: vi.fn(),
    openHistory: vi.fn(),
    pluginPages: ref([]),
    activePluginPage: ref(),
    openPluginPage: vi.fn(),
    activeLibraryName: ref('英语单词库'),
    activeLibraryPath: ref('/home/user/english-deck'),
    activeLibraryId: ref('ws-1'),
    recentLibraries: ref([
      { id: 'ws-missing', name: '已移动学习库', path: '/moved/library', open: openFailed },
    ]),
  }

  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp({ render: () => h(AppSidebar, { collapsed: false, canToggle: true }) }).use(
    pinia,
  )
  app.mount(host)
  cleanups.push(() => {
    app.unmount()
    disposePinia(pinia)
    host.remove()
  })

  const notifications = useNotifications(pinia)
  host.querySelector<HTMLButtonElement>('.sidebar-library-trigger')!.click()
  await nextTick()
  host.querySelector<HTMLButtonElement>('.sidebar-library-item')!.click()
  await nextTick()
  await Promise.resolve()

  expect(openFailed).toHaveBeenCalledOnce()
  expect(notifications.notifications.value).toHaveLength(1)
  expect(notifications.notifications.value[0]?.level).toBe('error')
  expect(notifications.notifications.value[0]?.channel).toBe('workspace')
  expect(String(notifications.notifications.value[0]?.text)).toContain('找不到该工作目录')
})

it('observes sidebar group headings and root font-size mutations to keep selection aligned', async () => {
  let resizeCallback: ResizeObserverCallback | undefined
  const observed = new Set<Element>()
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: ResizeObserverCallback) {
        resizeCallback = callback
      }
      observe = vi.fn((el: Element) => {
        observed.add(el)
      })
      unobserve = vi.fn((el: Element) => {
        observed.delete(el)
      })
      disconnect = vi.fn(() => {
        observed.clear()
      })
    },
  )
  const frames: FrameRequestCallback[] = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    frames.push(cb)
    return frames.length
  })
  vi.stubGlobal('cancelAnimationFrame', vi.fn())

  context.application = {
    library: ref({ practices: [] }),
    tab: ref('overview'),
    review: ref(),
    mixed: ref(),
    modal: ref(),
    navigate: vi.fn(),
    openHistory: vi.fn(),
    pluginPages: ref([]),
    activePluginPage: ref(),
    openPluginPage: vi.fn(),
  }

  const host = document.createElement('div')
  document.body.append(host)
  const pinia = createPinia()
  const app = createApp({ render: () => h(AppSidebar, { collapsed: false, canToggle: true }) }).use(
    pinia,
  )
  app.mount(host)
  cleanups.push(() => {
    document.documentElement.style.fontSize = ''
    app.unmount()
    disposePinia(pinia)
    host.remove()
  })

  const headings = [...host.querySelectorAll<HTMLElement>('.sidebar-group-heading')]
  expect(headings.length).toBeGreaterThan(0)
  for (const heading of headings) expect(observed.has(heading)).toBe(true)

  const active = host.querySelector<HTMLElement>('.nav-link[aria-current="page"]')!
  const pill = host.querySelector<HTMLElement>('.sidebar-nav-selection')!
  let top = 24
  Object.defineProperty(active, 'offsetWidth', { configurable: true, get: () => 180 })
  Object.defineProperty(active, 'offsetHeight', { configurable: true, get: () => 44 })
  Object.defineProperty(active, 'offsetLeft', { configurable: true, get: () => 0 })
  Object.defineProperty(active, 'offsetTop', { configurable: true, get: () => top })

  resizeCallback?.([], {} as ResizeObserver)
  expect(pill.style.transform).toBe('translate(0px, 24px)')

  // Simulate group heading growing by 7px at 150% root font-size while active link stays 44px.
  top = 31
  resizeCallback?.([], {} as ResizeObserver)
  expect(pill.style.transform).toBe('translate(0px, 31px)')

  // Simulate root fontSize mutation changing rem spacing.
  top = 38
  document.documentElement.style.fontSize = '150%'
  await Promise.resolve()
  while (frames.length) frames.shift()?.(0)
  expect(pill.style.transform).toBe('translate(0px, 38px)')
})

it('keeps one folder icon, shows the library monogram, and moves shortcuts into Help', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn()
      unobserve = vi.fn()
      disconnect = vi.fn()
    },
  )
  context.workspaceBrowser = {}
  const modal = ref<string | null>(null)
  context.application = {
    library: ref({ practices: [] }),
    tab: ref('overview'),
    review: ref(),
    mixed: ref(),
    modal,
    navigate: vi.fn(),
    openHistory: vi.fn(),
    pluginPages: ref([]),
    activePluginPage: ref(),
    openPluginPage: vi.fn(),
    activeLibraryName: ref('english-deck'),
    activeLibraryPath: ref('/home/user/english-deck'),
    activeLibraryId: ref('ws-1'),
    recentLibraries: ref([]),
  }
  const host = document.createElement('div')
  document.body.append(host)
  const pinia = createPinia()
  const app = createApp({ render: () => h(AppSidebar, { collapsed: false, canToggle: true }) }).use(
    pinia,
  )
  app.mount(host)
  cleanups.push(() => {
    app.unmount()
    disposePinia(pinia)
    host.remove()
  })

  const trigger = host.querySelector<HTMLButtonElement>('.sidebar-library-trigger')!
  expect(trigger.querySelector('.sidebar-library-monogram')?.textContent).toBe('E')
  expect(trigger.querySelector('.sidebar-library-name')?.textContent).toBe('english-deck')
  expect(trigger.querySelector('.sidebar-library-chevron')).not.toBeNull()
  expect(host.querySelector('.sidebar-library-icon')).toBeNull()
  // Desktop builds mark the toolbar-aligned first row as a deep drag region.
  expect(host.querySelector('.sidebar-titlebar')?.getAttribute('data-tauri-drag-region')).toBe(
    'deep',
  )
  expect(host.querySelector('.sidebar-titlebar .sidebar-toggle')).not.toBeNull()
  expect(host.querySelector('.main-nav .sidebar-help')).toBeNull()
  expect(host.querySelector('.main-nav a[href*="github"]')).toBeNull()

  const help = host.querySelector<HTMLButtonElement>('.sidebar-bottom .sidebar-help')!
  expect(help.getAttribute('aria-label')).toBe('帮助')
  help.click()
  await nextTick()
  const panel = host.querySelector('.sidebar-help-panel')!
  expect(panel.querySelector('a')?.getAttribute('href')).toBe('https://github.com/KraHsu/repeaty')
  expect(panel.querySelector('.sidebar-help-kbd')?.textContent).toBe('Shift+?')
  panel.querySelector<HTMLButtonElement>('button.sidebar-help-item')!.click()
  await nextTick()
  expect(modal.value).toBe('shortcuts')
  expect(host.querySelector('.sidebar-help-panel')).toBeNull()
})
