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
}))

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    isMaximized: vi.fn(async () => false),
    isFocused: vi.fn(async () => true),
    onResized: vi.fn(async () => () => {}),
    onFocusChanged: vi.fn(async () => () => {}),
    onScaleChanged: vi.fn(async () => () => {}),
    listen: vi.fn(async () => () => {}),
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
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('shows Repeaty — {libraryName} when a workspace is open and bridges desktop workspace & backup error state', async () => {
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
  expect(host.querySelector('.desktop-titlebar-name')?.textContent).toBe('Repeaty')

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

  expect(host.querySelector('.desktop-titlebar-name')?.textContent).toBe('Repeaty — StudyNotes')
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
