// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref, shallowRef } from 'vue'
import { shellBridgeKey, type DesktopShellSnapshot } from '../app/createApplication'
import DesktopTitlebar from './DesktopTitlebar.vue'
import DesktopSettings from './DesktopSettings.vue'

const mocks = vi.hoisted(() => ({
  workspaceStatus: undefined as unknown,
  automaticBackupReport: undefined as unknown,
  recentWorkspace: vi.fn(async () => {}),
  chooseWorkspace: vi.fn(async () => {}),
  application: undefined as unknown,
  listeners: new Map<string, (event: { payload: unknown }) => void>(),
}))

vi.mock('../app/context', () => ({ useOptionalApplication: () => mocks.application }))

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    isMaximized: vi.fn(async () => false),
    isFocused: vi.fn(async () => true),
    onResized: vi.fn(async () => () => {}),
    onFocusChanged: vi.fn(async () => () => {}),
    onScaleChanged: vi.fn(async () => () => {}),
    listen: vi.fn(async (event: string, handler: (event: { payload: unknown }) => void) => {
      mocks.listeners.set(event, handler)
      return () => {
        if (mocks.listeners.get(event) === handler) mocks.listeners.delete(event)
      }
    }),
    minimize: vi.fn(async () => {}),
    toggleMaximize: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  }),
}))

vi.mock('./snap-layout', () => ({
  createSnapRegionController: () => ({
    enabled: ref(false),
    hovered: ref(false),
    pressed: ref(false),
    start: vi.fn(async () => {}),
    sync: vi.fn(async () => {}),
    dispose: vi.fn(async () => {}),
  }),
  nativeSnapDriver: () => ({}),
  snapRegion: () => null,
}))

vi.mock('./workspaces', async () => {
  const { shallowRef } = await import('vue')
  mocks.workspaceStatus = shallowRef()
  return {
    get workspaceStatus() {
      return mocks.workspaceStatus
    },
    recentWorkspace: mocks.recentWorkspace,
    chooseWorkspace: mocks.chooseWorkspace,
  }
})

vi.mock('./workspace-backups', async () => {
  const { shallowRef } = await import('vue')
  mocks.automaticBackupReport = shallowRef()
  return {
    get automaticBackupReport() {
      return mocks.automaticBackupReport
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
  ;(mocks.workspaceStatus as ReturnType<typeof shallowRef>).value = undefined
  ;(mocks.automaticBackupReport as ReturnType<typeof shallowRef>).value = undefined
  mocks.recentWorkspace.mockClear()
  mocks.chooseWorkspace.mockClear()
  mocks.application = undefined
  mocks.listeners.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('draws its own window buttons off macOS and bridges desktop workspace & backup error state', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn()
      unobserve = vi.fn()
      disconnect = vi.fn()
    },
  )

  const snapshots: Array<DesktopShellSnapshot | null> = []
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp({ render: () => h(DesktopTitlebar) })
  app.provide(shellBridgeKey, {
    updateDesktopShell: (snapshot) => {
      snapshots.push(snapshot)
    },
    openWorkspace: vi.fn(),
  })
  app.mount(host)
  cleanups.push(() => {
    app.unmount()
    host.remove()
  })

  await nextTick()
  // happy-dom reports Linux: Repeaty draws the window buttons over the unified toolbar row.
  expect(document.documentElement.dataset.windowControls).toBe('custom')
  expect(host.querySelectorAll('.desktop-window-controls button')).toHaveLength(3)
  expect(host.querySelector('.desktop-titlebar [data-tauri-drag-region]')).not.toBeNull()
  expect(snapshots.at(-1)?.workspace).toBeNull()

  ;(mocks.workspaceStatus as ReturnType<typeof shallowRef>).value = {
    epoch: '00000000-0000-4000-8000-000000000001',
    active: {
      id: '00000000-0000-4000-8000-000000000010',
      token: '00000000-0000-4000-8000-000000000020',
      path: '\\\\?\\C:\\Users\\alice\\StudyNotes',
    },
    recent: [
      {
        id: '00000000-0000-4000-8000-000000000011',
        path: '\\\\?\\C:\\Users\\alice\\JapaneseDeck',
      },
    ],
    error: null,
  }
  ;(mocks.automaticBackupReport as ReturnType<typeof shallowRef>).value = {
    token: '00000000-0000-4000-8000-000000000020',
    reports: [],
    error: new Error('目标磁盘不可用'),
  }
  await nextTick()

  const latest = snapshots.at(-1)!
  expect(latest.workspace).toEqual({
    id: '00000000-0000-4000-8000-000000000010',
    name: 'StudyNotes',
    path: 'C:\\Users\\alice\\StudyNotes',
  })
  expect(latest.autoBackupError).toBe('目标磁盘不可用')
  expect(latest.recent).toHaveLength(1)
  expect(latest.recent[0]!.name).toBe('JapaneseDeck')
  // Native request keeps the original verbatim path!
  await latest.recent[0]!.open()
  expect(mocks.recentWorkspace).toHaveBeenCalledExactlyOnceWith(
    '\\\\?\\C:\\Users\\alice\\JapaneseDeck',
    '00000000-0000-4000-8000-000000000011',
  )
})

it('renders an Open Library page button in DesktopSettings workspace section instead of dead-end text (P0-A6)', async () => {
  const openWorkspace = vi.fn()
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp({ render: () => h(DesktopSettings, { section: 'workspace' }) })
  app.provide(shellBridgeKey, {
    updateDesktopShell: vi.fn(),
    openWorkspace,
  })
  app.mount(host)
  cleanups.push(() => {
    app.unmount()
    host.remove()
  })

  await nextTick()
  const btn = [...host.querySelectorAll('button')].find((el) =>
    el.textContent?.includes('打开学习库页'),
  )!
  expect(btn).toBeDefined()
  btn.click()
  expect(openWorkspace).toHaveBeenCalledOnce()
})

it('leaves macOS window buttons to the system traffic lights', async () => {
  vi.stubGlobal('navigator', {
    ...navigator,
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15',
    platform: 'MacIntel',
  })
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn()
      unobserve = vi.fn()
      disconnect = vi.fn()
    },
  )
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp({ render: () => h(DesktopTitlebar) })
  app.mount(host)
  await nextTick()
  expect(document.documentElement.dataset.windowControls).toBe('native')
  expect(document.documentElement.dataset.windowPlatform).toBe('macos')
  expect(host.querySelector('.desktop-window-controls')).toBeNull()
  expect(host.querySelector('.desktop-titlebar')?.classList).toContain('has-native-controls')
  // The Windows Snap geometry bridge never starts on macOS.
  expect(mocks.listeners.has('window-snap-invalidated')).toBe(false)
  app.unmount()
  host.remove()
  expect(document.documentElement.dataset.windowControls).toBeUndefined()
})

it('routes native menu commands through the application command table', async () => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn()
      unobserve = vi.fn()
      disconnect = vi.fn()
    },
  )
  const run = vi.fn(async (_id: string) => true)
  const navigate = vi.fn()
  const editDeck = vi.fn()
  const modal = ref<string | null>(null)
  mocks.application = { input: { run }, modal, navigate, editDeck }
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp({ render: () => h(DesktopTitlebar) })
  app.mount(host)
  await vi.waitFor(() => expect(mocks.listeners.has('desktop-menu-command')).toBe(true))
  const send = (payload: unknown) => mocks.listeners.get('desktop-menu-command')!({ payload })

  send({ command: 'new-card' })
  send({ command: 'toggle-sidebar' })
  send({ command: 'toggle-logs' })
  send({ command: 'start-review' })
  send({ command: 'shortcuts' })
  expect(run.mock.calls.map(([id]) => id)).toEqual([
    'app.add',
    'app.sidebar',
    'app.logs',
    'app.review',
    'app.shortcuts',
  ])
  send({ command: 'settings' })
  send({ command: 'new-deck' })
  send({ command: 'open-library' })
  expect(navigate).toHaveBeenCalledExactlyOnceWith('settings')
  expect(editDeck).toHaveBeenCalledOnce()
  expect(mocks.chooseWorkspace).toHaveBeenCalledExactlyOnceWith('open')

  // A dialog owns the window: direct actions wait, unknown payloads are ignored.
  modal.value = 'card'
  send({ command: 'settings' })
  send({ command: 'open-library' })
  send({ command: 'quit' })
  send('settings')
  expect(navigate).toHaveBeenCalledOnce()
  expect(mocks.chooseWorkspace).toHaveBeenCalledOnce()

  app.unmount()
  host.remove()
  expect(mocks.listeners.has('desktop-menu-command')).toBe(false)
})
