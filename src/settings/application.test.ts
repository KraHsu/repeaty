// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, type Component } from 'vue'
import { createApplicationSettings, resolveSettingsCategoryAlias } from './application'
import { locale, setLocale } from '../i18n'
import { PREFERENCES_KEY, restorePreferences, setPreference } from '../preferences'
import { useSettingsStore } from '../settings-store'

const cleanups: (() => void)[] = []
let values: Map<string, string>
beforeEach(() => {
  values = new Map()
  useSettingsStore({
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value)
    },
  })
  restorePreferences()
  setLocale('zh-CN')
})
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup())
  setLocale('zh-CN')
})

function mount(component: Component) {
  const host = document.createElement('div')
  document.body.append(host)
  const app = createApp(component)
  app.mount(host)
  cleanups.push(() => {
    app.unmount()
    host.remove()
  })
  return host
}

it('keeps builtin declarations reactive and writes only the existing preference records in their active scope', () => {
  let scope = 'first-library'
  const entries = createApplicationSettings({ scope: () => scope })
  const appearance = entries.find(({ contribution }) => contribution.id === 'appearance')!
  const notifications = entries.find(({ contribution }) => contribution.id === 'notifications')!
  const languageEntry = entries.find(({ contribution }) => contribution.id === 'language')!
  // Interface language lives with language packs under 通用 → 语言, not under 界面.
  expect(languageEntry.contribution.category?.map(({ id }) => id)).toEqual(['general', 'language'])
  expect(appearance.contribution.fields!.some(({ key }) => key === 'locale')).toBe(false)
  const language = languageEntry.contribution.fields![0]!
  expect(language.key).toBe('locale')
  expect(language.id).toBe('settings-language')
  const info = notifications.contribution.fields![0]!
  language.onChange('en')
  expect(locale.value).toBe('en')
  expect(appearance.contribution.category![0]!.title).toBe('General')
  info.onChange(false)
  expect(JSON.parse(values.get(PREFERENCES_KEY)!)).toEqual({
    theme: 'system',
    popupInfo: false,
    popupWarning: true,
    popupError: true,
  })
  setPreference('popupInfo', true)
  expect(info.modelValue).toBe(true)
  info.onChange('false')
  expect(info.modelValue).toBe(true)
  scope = 'second-library'
  expect(appearance.isCurrent()).toBe(false)
  info.onChange(false)
  language.onChange('zh-CN')
  expect(info.modelValue).toBe(true)
  expect(locale.value).toBe('en')
  expect(entries.some(({ contribution }) => contribution.id === 'workspace')).toBe(false)
})

it('merges duplicate Reading categories under study.reading, moves sync under workspace.sync, and registers About', () => {
  const applyOfflineUpdate = vi.fn()
  const entries = createApplicationSettings({
    scope: () => 'workspace-one',
    platformSettings: defineComponent({
      props: { section: String },
      setup: (props) => () => h('p', { 'data-section': props.section }, props.section),
    }),
    offlineUpdateReady: () => true,
    applyOfflineUpdate,
    busy: () => false,
  })
  const workspace = entries.find(({ contribution }) => contribution.id === 'workspace')!
  const mcp = entries.find(({ contribution }) => contribution.id === 'mcp')!
  const materialReading = entries.find(
    ({ contribution }) => contribution.id === 'material-reading',
  )!
  const studyReading = entries.find(({ contribution }) => contribution.id === 'study-reading')!
  const sync = entries.find(({ contribution }) => contribution.id === 'sync')!
  const about = entries.find(({ contribution }) => contribution.id === 'about')!

  expect(workspace.standalone).toBe(true)
  expect(mcp.standalone).toBe(true)
  expect(mount(workspace.contribution.component!).textContent).toBe('workspace')
  expect(mount(mcp.contribution.component!).textContent).toBe('mcp')

  // Duplicate Reading categories are merged under study.reading (no general.reading).
  expect(materialReading.contribution.category?.map(({ id }) => id)).toEqual(['study', 'reading'])
  expect(studyReading.contribution.category?.map(({ id }) => id)).toEqual(['study', 'reading'])
  expect(
    entries.some(
      ({ contribution }) =>
        contribution.category?.map(({ id }) => id).join('.') === 'general.reading',
    ),
  ).toBe(false)

  // Device sync lives under workspace.sync, keeping connections.sync alias.
  expect(sync.contribution.category?.map(({ id }) => id)).toEqual(['workspace', 'sync'])
  expect(resolveSettingsCategoryAlias('connections.sync')).toBe('workspace.sync')
  expect(resolveSettingsCategoryAlias('general.reading')).toBe('study.reading')

  // About category renders version, license, GitHub link, and web update refresh when ready.
  expect(about.contribution.category?.map(({ id }) => id)).toEqual(['about'])
  const aboutHost = mount(about.contribution.component!)
  expect(aboutHost.textContent).toContain('关于 Repeaty')
  expect(aboutHost.textContent).toContain('AGPL-3.0-only')
  expect(aboutHost.querySelector('a[href="https://github.com/KraHsu/repeaty"]')).not.toBeNull()
  const refreshButton = [...aboutHost.querySelectorAll('button')].find((btn) =>
    btn.textContent?.includes('刷新以更新版本'),
  )!
  expect(refreshButton).toBeDefined()
  refreshButton.click()
  expect(applyOfflineUpdate).toHaveBeenCalledOnce()

  expect(entries.map(({ contribution }) => contribution.id)).toEqual([
    'appearance',
    'notifications',
    'input',
    'language',
    'language-packs',
    'menus',
    'material-search',
    'search-index',
    'study-review',
    'study-queue',
    'study-reading',
    'material-reading',
    'workspace',
    'sync',
    'mcp',
    'capture',
    'experience',
    'proxy',
    'ai',
    'reading-appearance',
    'navigation',
    'about',
  ])
  expect(
    entries.some(({ contribution }) => contribution.category?.some(({ id }) => id === 'plugins')),
  ).toBe(false)
})

it('registers translated theme choices in Appearance and guards changes from an inactive library', () => {
  let scope = 'first-library'
  const appearance = createApplicationSettings({ scope: () => scope }).find(
    ({ contribution }) => contribution.id === 'appearance',
  )!
  const theme = appearance.contribution.fields!.find(({ key }) => key === 'theme')!
  expect(theme.modelValue).toBe('system')
  expect(theme.options).toEqual([
    { value: 'system', label: '跟随系统' },
    { value: 'light', label: '浅色' },
    { value: 'dark', label: '深色' },
  ])
  theme.onChange('dark')
  expect(theme.modelValue).toBe('dark')
  expect(JSON.parse(values.get(PREFERENCES_KEY)!)).toMatchObject({ theme: 'dark' })
  setLocale('en')
  expect(theme.label).toBe('Color mode')
  expect(theme.options?.[0]?.label).toBe('Follow system')
  theme.onChange('sepia')
  expect(theme.modelValue).toBe('dark')
  scope = 'second-library'
  theme.onChange('light')
  expect(theme.modelValue).toBe('dark')
})

it('registers device sync under workspace.sync when syncSettings is provided without desktop platformSettings', () => {
  const entries = createApplicationSettings({
    scope: () => 'local:repeaty',
    syncSettings: defineComponent({
      setup: () => () => h('div', { 'data-sync': 'web' }, 'web-sync'),
    }),
  })
  const sync = entries.find(({ contribution }) => contribution.id === 'sync')!
  expect(sync).toBeDefined()
  expect(sync.standalone).toBe(true)
  expect(sync.contribution.category?.map(({ id }) => id)).toEqual(['workspace', 'sync'])
  expect(mount(sync.contribution.component!).textContent).toBe('web-sync')
  expect(entries.some(({ contribution }) => contribution.id === 'workspace')).toBe(false)
  expect(entries.some(({ contribution }) => contribution.id === 'mcp')).toBe(false)
  expect(entries.some(({ contribution }) => contribution.id === 'experience')).toBe(false)
})

it('keeps desktop workspace and connection setting titles and categories reactive across locale switches', () => {
  const entries = createApplicationSettings({
    scope: () => 'workspace-locale',
    platformSettings: defineComponent({
      props: { section: String },
      setup: (props) => () => h('p', props.section),
    }),
  })
  const capture = entries.find(({ contribution }) => contribution.id === 'capture')!
  const sync = entries.find(({ contribution }) => contribution.id === 'sync')!
  const mcp = entries.find(({ contribution }) => contribution.id === 'mcp')!
  const proxy = entries.find(({ contribution }) => contribution.id === 'proxy')!

  expect(capture.contribution.title).toBe('快捷收集')
  expect(capture.contribution.category?.map((item) => item.title)).toEqual(['连接', '快捷收集'])
  expect(sync.contribution.category?.map((item) => item.title)).toEqual(['学习库', '设备同步'])
  expect(mcp.contribution.category?.map((item) => item.title)).toEqual(['连接', 'MCP 连接'])
  expect(proxy.contribution.category?.map((item) => item.title)).toEqual(['连接', '网络代理'])

  setLocale('en')
  expect(capture.contribution.title).toBe('Quick capture')
  expect(capture.contribution.category?.map((item) => item.title)).toEqual([
    'Connections',
    'Quick capture',
  ])
  expect(sync.contribution.category?.map((item) => item.title)).toEqual(['Library', 'Device sync'])
  expect(mcp.contribution.category?.map((item) => item.title)).toEqual([
    'Connections',
    'MCP connection',
  ])
  expect(proxy.contribution.category?.map((item) => item.title)).toEqual([
    'Connections',
    'Network proxy',
  ])
})

it('rebuilds the material search index from 通用 → 搜索 and reports the result', async () => {
  const { registerMaterialSearchIndex } = await import('./search-index')
  let scope = 'search-library'
  const index = { rebuild: vi.fn() }
  const release = registerMaterialSearchIndex('search-library', index)
  const entry = createApplicationSettings({ scope: () => scope }).find(
    ({ contribution }) => contribution.id === 'search-index',
  )!
  expect(entry.standalone).toBe(true)
  expect(entry.contribution.category?.map(({ id }) => id)).toEqual(['general', 'search'])
  const host = mount(entry.contribution.component!)
  const status = host.querySelector('[role="status"]')!
  expect(status.textContent).toBe('')
  host.querySelector<HTMLButtonElement>('[data-search-index-rebuild]')!.click()
  await Promise.resolve()
  expect(index.rebuild).toHaveBeenCalledOnce()
  expect(status.textContent).toContain('检索索引已清除')
  // A stale view from another library never rebuilds the new library's index.
  scope = 'other-library'
  host.querySelector<HTMLButtonElement>('[data-search-index-rebuild]')!.click()
  expect(index.rebuild).toHaveBeenCalledOnce()
  release()
})
