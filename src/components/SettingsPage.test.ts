// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, nextTick, ref, shallowReactive, type App } from 'vue'
import SettingsPage from './SettingsPage.vue'
import { shellBridgeKey } from '../app/shell-bridge'
import { setLocale } from '../i18n'
import type { PluginInstallation } from '../plugins/types'
import type { SettingsEntry } from '../settings/types'

const boundary = vi.hoisted(() => ({
  state: {} as {
    installations: PluginInstallation[]
    scope: { value: string }
    application: SettingsEntry[]
  },
}))
vi.mock('../plugins', () => ({
  usePlugins: () => ({ installedPlugins: boundary.state.installations, pluginEnabled: () => true }),
}))
vi.mock('../plugins/manager', () => ({
  usePluginManager: () => ({ pluginScope: boundary.state.scope }),
}))
vi.mock('../settings/application', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../settings/application')>()
  return {
    ...actual,
    createApplicationSettings: () => boundary.state.application,
  }
})
let app: App | undefined
let host: HTMLDivElement
const originalMatchMedia = window.matchMedia
function mockViewport(mobile: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('max-width: 720px') ? mobile : !mobile,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  })
}
beforeEach(() => {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: originalMatchMedia,
  })
  boundary.state = {
    installations: shallowReactive([]),
    scope: ref('one'),
    application: [
      {
        ownerId: 'application',
        scope: 'one',
        isCurrent: () => true,
        contribution: {
          id: 'appearance',
          title: 'Appearance',
          category: [
            { id: 'general', title: 'General' },
            { id: 'appearance', title: 'Appearance' },
          ],
          fields: [{ key: 'name', label: 'Application field', modelValue: 'app', onChange() {} }],
        },
      },
    ],
  }
  host = document.createElement('div')
  document.body.append(host)
})
afterEach(() => {
  app?.unmount()
  host.remove()
  setLocale('zh-CN')
})
function plugin(path: string[]) {
  boundary.state.installations.push({
    plugin: {
      id: 'example',
      label: 'Example',
      kind: 'frontend',
      version: 1,
      reviewPanel: { render: () => null },
    },
    settings: shallowReactive([
      {
        id: 'display',
        title: 'Plugin preferences',
        category: path.map((id) => ({ id, title: id })),
        fields: [{ key: 'name', label: 'Plugin field', modelValue: 'plugin', onChange() {} }],
      },
    ]),
  })
}
function mount(props: { focusCategory?: string } = {}) {
  app = createApp(SettingsPage, props)
  app.mount(host)
}
it('opens a requested settings category without trapping later user navigation', async () => {
  mount({ focusCategory: 'general.appearance' })
  expect(category('general.appearance').getAttribute('aria-selected')).toBe('true')
  category('general').click()
  await nextTick()
  expect(category('general').getAttribute('aria-selected')).toBe('true')
  boundary.state.installations.push({
    plugin: { id: 'other', label: 'Other', version: 1, kind: 'frontend' },
    settings: [],
  } as unknown as PluginInstallation)
  await nextTick()
  expect(category('general').getAttribute('aria-selected')).toBe('true')
})
function category(key: string) {
  return host.querySelector<HTMLButtonElement>(`[data-category-key="${key}"]`)!
}
it('merges application and plugin fields and keeps focus separate from tree selection', async () => {
  plugin(['general', 'appearance'])
  mount()
  const navigation = host.querySelector('[role=tree]')!
  expect(navigation.getAttribute('aria-label')).toBe('设置分类')
  expect(host.querySelectorAll('[data-category-key="general.appearance"]')).toHaveLength(1)
  expect(category('general.appearance').title).toBe(
    category('general.appearance').textContent?.trim(),
  )
  expect(host.querySelectorAll('.settings-panel .ui-setting-field')).toHaveLength(2)
  expect(
    [...host.querySelectorAll('[role=treeitem]')].some(
      (button) => button.textContent?.trim() === '插件设置',
    ),
  ).toBe(false)
  category('general').focus()
  category('general').dispatchEvent(
    new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
  )
  await nextTick()
  await nextTick()
  expect(category('general').getAttribute('aria-selected')).toBe('true')
  expect(document.activeElement).toBe(category('general.appearance'))
  category('general.appearance').dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
  )
  await nextTick()
  await nextTick()
  expect(category('general.appearance').getAttribute('aria-selected')).toBe('true')
  expect(host.querySelectorAll('.settings-panel input')).toHaveLength(2)
  category('general.appearance').dispatchEvent(
    new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }),
  )
  await nextTick()
  await nextTick()
  expect(document.activeElement).toBe(category('general'))
})
it('selects an existing application category when the active plugin-only branch is removed', async () => {
  plugin(['study', 'review'])
  mount()
  category('study.review').click()
  await nextTick()
  expect(host.querySelector('.plugin-configuration')).not.toBeNull()
  boundary.state.installations.splice(0)
  await nextTick()
  await nextTick()
  expect(category('general').getAttribute('aria-selected')).toBe('true')
  expect(host.querySelector('[data-category-key="study"]')).toBeNull()
  expect(host.querySelector('.plugin-configuration')).toBeNull()
  expect(host.querySelector('input')?.value).toBe('app')
})

it('renders a unified grouped drill-down list on mobile viewports without a separate Plugin Settings bucket', async () => {
  mockViewport(true)
  plugin(['study', 'review'])
  mount()
  await nextTick()
  expect(host.querySelector('[role=tree]')).toBeNull()
  expect(host.querySelector('.settings-mobile-category')).toBeNull()
  expect(host.querySelector('.settings-mobile-root')).not.toBeNull()
  expect(host.querySelector('.settings-mobile-detail')).toBeNull()
  expect(
    [...host.querySelectorAll('.settings-mobile-group-label, .settings-mobile-row')].some(
      (element) => element.textContent?.trim() === '插件设置',
    ),
  ).toBe(false)
  expect(category('general.appearance')).not.toBeNull()
  const pluginRow = category('study.review')
  expect(pluginRow).not.toBeNull()
  expect(pluginRow.querySelector('.settings-mobile-plugin-tag')?.textContent?.trim()).toBe('插件')

  pluginRow.click()
  await nextTick()
  expect(host.querySelector('.settings-mobile-root')).toBeNull()
  expect(host.querySelector('.settings-mobile-detail-header')).not.toBeNull()
  expect(host.querySelector('.plugin-configuration')).not.toBeNull()

  host.querySelector<HTMLButtonElement>('.settings-mobile-back')!.click()
  await nextTick()
  expect(host.querySelector('.settings-mobile-root')).not.toBeNull()
  expect(host.querySelector('.settings-mobile-detail')).toBeNull()

  category('study.review').click()
  await nextTick()
  expect(host.querySelector('.settings-mobile-detail')).not.toBeNull()
  boundary.state.installations.splice(0)
  await nextTick()
  await nextTick()
  expect(host.querySelector('.settings-mobile-root')).not.toBeNull()
  expect(host.querySelector('[data-category-key="study.review"]')).toBeNull()
})

it('auto-drills into a requested focusCategory on mobile and filters categories by search', async () => {
  mockViewport(true)
  plugin(['study', 'review'])
  mount({ focusCategory: 'general.appearance' })
  await nextTick()
  expect(host.querySelector('.settings-mobile-detail')).not.toBeNull()
  expect(host.querySelector<HTMLInputElement>('.settings-panel input')?.value).toBe('app')

  host.querySelector<HTMLButtonElement>('.settings-mobile-back')!.click()
  await nextTick()
  const search = host.querySelector<HTMLInputElement>('.settings-mobile-search input')!
  search.value = 'review'
  search.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
  expect(host.querySelector('[data-category-key="study.review"]')).not.toBeNull()
  expect(host.querySelector('[data-category-key="general.appearance"]')).toBeNull()
})

it('preserves the active category detail when resizing from desktop to mobile viewport', async () => {
  let mobile = false
  const listeners = new Map<string, Set<(event: MediaQueryListEvent) => void>>()
  const lists = new Map<string, { matches: boolean; media: string }>()
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => {
      const state = {
        matches: query.includes('max-width: 720px') ? mobile : !mobile,
        media: query,
      }
      lists.set(query, state)
      const queryListeners = listeners.get(query) ?? new Set()
      listeners.set(query, queryListeners)
      return {
        get matches() {
          return state.matches
        },
        media: query,
        onchange: null,
        addListener: vi.fn((fn: (event: MediaQueryListEvent) => void) => queryListeners.add(fn)),
        removeListener: vi.fn((fn: (event: MediaQueryListEvent) => void) =>
          queryListeners.delete(fn),
        ),
        addEventListener: vi.fn((event: string, fn: (event: MediaQueryListEvent) => void) => {
          if (event === 'change') queryListeners.add(fn)
        }),
        removeEventListener: vi.fn((event: string, fn: (event: MediaQueryListEvent) => void) => {
          if (event === 'change') queryListeners.delete(fn)
        }),
        dispatchEvent: vi.fn(),
      }
    }),
  })
  function resizeTo(nextMobile: boolean) {
    mobile = nextMobile
    for (const [query, state] of lists) {
      state.matches = query.includes('max-width: 720px') ? mobile : !mobile
      const event = { matches: state.matches, media: query } as MediaQueryListEvent
      for (const listener of listeners.get(query) ?? []) listener(event)
    }
  }

  mount()
  await nextTick()
  expect(host.querySelector('[role=tree]')).not.toBeNull()
  category('general.appearance').click()
  await nextTick()
  expect(category('general.appearance').getAttribute('aria-selected')).toBe('true')

  resizeTo(true)
  await nextTick()
  await nextTick()
  expect(host.querySelector('[role=tree]')).toBeNull()
  expect(host.querySelector('.settings-mobile-detail')).not.toBeNull()
  expect(host.querySelector('.settings-mobile-root')).toBeNull()
  expect(host.querySelector<HTMLInputElement>('.settings-panel input')?.value).toBe('app')

  host.querySelector<HTMLButtonElement>('.settings-mobile-back')!.click()
  await nextTick()
  expect(host.querySelector('.settings-mobile-root')).not.toBeNull()
  expect(host.querySelector('.settings-mobile-detail')).toBeNull()
})

it('uses the canonical localized title for connections.capture across locales', async () => {
  plugin(['connections', 'capture'])
  mount()
  await nextTick()
  expect(category('connections.capture').textContent?.trim()).toBe('快捷收集')
  setLocale('en')
  await nextTick()
  expect(category('connections.capture').textContent?.trim()).toBe('Quick capture')
})

it('resolves legacy connections.sync focusCategory alias to workspace.sync', async () => {
  boundary.state.application.push({
    ownerId: 'application',
    scope: 'one',
    isCurrent: () => true,
    contribution: {
      id: 'sync',
      title: '设备同步',
      category: [
        { id: 'workspace', title: '工作目录' },
        { id: 'sync', title: '设备同步' },
      ],
      fields: [{ key: 'relay', label: 'Relay', modelValue: '', onChange() {} }],
    },
  })
  const clearPendingSyncConflicts = vi.fn()
  app = createApp(SettingsPage, { focusCategory: 'connections.sync' })
  app.provide(shellBridgeKey, {
    updateDesktopShell: vi.fn(),
    openWorkspace: vi.fn(),
    clearPendingSyncConflicts,
  })
  app.mount(host)
  await nextTick()
  expect(category('workspace.sync').getAttribute('aria-selected')).toBe('true')
  expect(clearPendingSyncConflicts).not.toHaveBeenCalled()

  category('general.appearance').click()
  await nextTick()
  expect(clearPendingSyncConflicts).toHaveBeenCalledOnce()
})
