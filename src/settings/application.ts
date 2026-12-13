import { defineAsyncComponent, defineComponent, h, markRaw, type Component } from 'vue'
import { license, version } from '../../package.json'
import { desktopEdition } from '../edition'
import { SettingGroup, UiButton, UiStatus } from '../components/ui'
import { t, languagePreference, languageOptions, isLocale, setLanguagePreference } from '../i18n'
import { preferences, setPreference, preferenceError } from '../preferences'
import type { SettingsCategory, SettingsContribution, SettingsEntry, SettingsField } from './types'
import { createAppearanceSettings } from './appearance'

const AiCardSkill = defineAsyncComponent(() => import('../components/AiCardSkill.vue'))
const StudySettings = defineAsyncComponent(() => import('../components/StudySettings.vue'))
const SearchSynonymSettings = defineAsyncComponent(
  () => import('../components/SearchSynonymSettings.vue'),
)
const SourceMetadataSettings = defineAsyncComponent(
  () => import('../components/SourceMetadataSettings.vue'),
)
const MenuSettings = defineAsyncComponent(() => import('../components/MenuSettings.vue'))
const InputSettings = defineAsyncComponent(() => import('../components/InputSettings.vue'))
const LanguageSettings = defineAsyncComponent(() => import('../components/LanguageSettings.vue'))

const SETTINGS_CATEGORY_ALIASES: Readonly<Record<string, string>> = {
  'connections.sync': 'workspace.sync',
  'general.reading': 'study.reading',
}

export function resolveSettingsCategoryAlias(key: string): string {
  return Object.hasOwn(SETTINGS_CATEGORY_ALIASES, key) ? SETTINGS_CATEGORY_ALIASES[key]! : key
}

export interface ApplicationSettingsOptions {
  scope: () => string
  platformSettings?: Component
  syncSettings?: Component
  offlineUpdateReady?: () => boolean
  applyOfflineUpdate?: () => void
  busy?: () => boolean
}

function createAboutSettingsComponent(options: ApplicationSettingsOptions) {
  return defineComponent({
    name: 'AboutSettingsEntry',
    setup() {
      return () =>
        h(
          SettingGroup,
          {
            title: t('关于 Repeaty'),
            description: t(
              desktopEdition
                ? '使用 FSRS 安排复习，数据保存在工作目录中。'
                : '使用 FSRS 安排复习，数据保存在当前浏览器。',
            ),
          },
          {
            actions:
              !desktopEdition && options.offlineUpdateReady?.() && options.applyOfflineUpdate
                ? () =>
                    h(
                      UiButton,
                      {
                        variant: 'secondary',
                        type: 'button',
                        disabled: Boolean(options.busy?.()),
                        onClick: options.applyOfflineUpdate,
                      },
                      () => t('刷新以更新版本'),
                    )
                : undefined,
            default: () =>
              h('dl', { class: 'm-0 grid gap-1 text-[var(--font-size-meta)]' }, [
                h(
                  'div',
                  {
                    class:
                      'flex items-center justify-between gap-4 border-b border-[var(--app-soft-line)] py-2',
                  },
                  [
                    h('dt', { class: 'text-[var(--ui-text-muted)]' }, t('版本')),
                    h('dd', { class: 'm-0' }, [
                      h(UiStatus, { tone: 'neutral' }, () => `v${version}`),
                    ]),
                  ],
                ),
                h(
                  'div',
                  {
                    class:
                      'flex items-center justify-between gap-4 border-b border-[var(--app-soft-line)] py-2',
                  },
                  [
                    h('dt', { class: 'text-[var(--ui-text-muted)]' }, t('运行环境')),
                    h(
                      'dd',
                      { class: 'm-0 text-[var(--ui-text)]' },
                      t(desktopEdition ? '桌面版' : '网页版'),
                    ),
                  ],
                ),
                h(
                  'div',
                  {
                    class:
                      'flex items-center justify-between gap-4 border-b border-[var(--app-soft-line)] py-2',
                  },
                  [
                    h('dt', { class: 'text-[var(--ui-text-muted)]' }, t('开源协议')),
                    h('dd', { class: 'm-0 font-mono text-[var(--ui-text)]' }, license),
                  ],
                ),
                h('div', { class: 'flex items-center justify-between gap-4 py-2' }, [
                  h('dt', { class: 'text-[var(--ui-text-muted)]' }, t('项目主页')),
                  h('dd', { class: 'm-0' }, [
                    h(
                      'a',
                      {
                        href: 'https://github.com/KraHsu/repeaty',
                        target: '_blank',
                        rel: 'noopener noreferrer',
                        class: 'text-[var(--ui-primary)] underline-offset-2 hover:underline',
                      },
                      'GitHub',
                    ),
                  ]),
                ]),
              ]),
          },
        )
    },
  })
}

function category(id: string, title: string): SettingsCategory {
  return {
    id,
    get title() {
      return t(title)
    },
  }
}

/** Stable declarations read the existing preferences directly; callers cache them per scope. */
export function createApplicationSettings(options: ApplicationSettingsOptions): SettingsEntry[] {
  const scope = options.scope()
  const isCurrent = () => options.scope() === scope
  const entry = (contribution: SettingsContribution, standalone = false): SettingsEntry => ({
    ownerId: 'application',
    contribution,
    scope,
    isCurrent,
    standalone,
  })
  const entries = [
    entry({
      id: 'appearance',
      get title() {
        return t('界面')
      },
      get error() {
        return preferenceError.value ? t(preferenceError.value) : undefined
      },
      category: [category('general', '通用'), category('appearance', '界面')],
      fields: [
        {
          key: 'locale',
          id: 'settings-language',
          type: 'select',
          get label() {
            return t('界面语言')
          },
          get modelValue() {
            return languagePreference.value
          },
          get options() {
            return [{ value: 'system', label: t('跟随系统') }, ...languageOptions]
          },
          onChange(value) {
            if (isCurrent() && (value === 'system' || isLocale(value))) setLanguagePreference(value)
          },
        },
        {
          key: 'theme',
          id: 'settings-theme',
          type: 'select',
          get label() {
            return t('颜色模式')
          },
          get description() {
            return t('跟随系统时，外观会随设备的浅色或深色模式自动切换。')
          },
          get modelValue() {
            return preferences.theme
          },
          get options() {
            return [
              { value: 'system', label: t('跟随系统') },
              { value: 'light', label: t('浅色') },
              { value: 'dark', label: t('深色') },
            ]
          },
          onChange(value) {
            if (isCurrent() && (value === 'system' || value === 'light' || value === 'dark')) {
              setPreference('theme', value)
            }
          },
        },
      ],
    }),
    entry({
      id: 'notifications',
      get title() {
        return t('弹出通知')
      },
      get description() {
        return t(
          '常规信息与警告在右下角弹出，严重错误以语义化弹窗提示；关闭弹出后改为在页面内显示。',
        )
      },
      get error() {
        return preferenceError.value ? t(preferenceError.value) : undefined
      },
      category: [category('general', '通用'), category('notifications', '通知')],
      fields: (
        [
          {
            key: 'popupInfo',
            label: '信息通知',
            description: '保存成功和一般提示，在右下角显示并在 5 秒后自动关闭。',
          },
          {
            key: 'popupWarning',
            label: '警告通知',
            description: '需要留意的情况，在右下角显示并需手动关闭。',
          },
          {
            key: 'popupError',
            label: '错误通知',
            description: '操作失败和严重错误，以语义化弹窗或右下角提示显示并需手动关闭。',
          },
        ] as const
      ).map(({ key, label, description }): SettingsField => {
        return {
          key,
          type: 'switch' as const,
          get label() {
            return t(label)
          },
          get description() {
            return t(description)
          },
          get modelValue() {
            return preferences[key]
          },
          onChange(value) {
            if (isCurrent() && typeof value === 'boolean') setPreference(key, value)
          },
        }
      }),
    }),
  ]
  for (const [id, title, categoryId, categoryTitle, component] of [
    ['input', '快捷键', 'input', '操作', InputSettings],
    ['language-packs', '语言与翻译', 'language', '语言', LanguageSettings],
    ['menus', '菜单与工具栏', 'input', '操作', MenuSettings],
    ['material-search', '材料搜索', 'search', '搜索', SearchSynonymSettings],
  ] as const) {
    entries.push(
      entry(
        {
          id,
          get title() {
            return t(title)
          },
          category: [category('general', '通用'), category(categoryId, categoryTitle)],
          component: markRaw(
            defineComponent({
              name: `${id.replace(/(?:^|-)(\w)/g, (_, ch: string) => ch.toUpperCase())}SettingsEntry`,
              setup: () => () => (isCurrent() ? h(component, { isCurrent }) : null),
            }),
          ),
        },
        true,
      ),
    )
  }
  for (const [section, title] of [
    ['review', '复习'],
    ['queue', '队列'],
    ['reading', '阅读'],
  ] as const) {
    entries.push(
      entry(
        {
          id: `study-${section}`,
          get title() {
            return t(title)
          },
          category: [category('study', '学习'), category(section, title)],
          component: markRaw(
            defineComponent({
              name: `StudySettings${section}`,
              setup: () => () => (isCurrent() ? h(StudySettings, { section, isCurrent }) : null),
            }),
          ),
        },
        true,
      ),
    )
  }
  entries.push(
    entry(
      {
        id: 'material-reading',
        get title() {
          return t('材料属性')
        },
        category: [category('study', '学习'), category('reading', '阅读')],
        component: markRaw(
          defineComponent({
            name: 'MaterialReadingSettingsEntry',
            setup: () => () => (isCurrent() ? h(SourceMetadataSettings, { isCurrent }) : null),
          }),
        ),
      },
      true,
    ),
  )
  if (options.platformSettings) {
    const PlatformSettings = options.platformSettings
    for (const section of ['workspace', 'sync', 'mcp', 'capture', 'experience', 'proxy'] as const) {
      entries.push(
        entry(
          {
            id: section,
            get title() {
              return section === 'sync'
                ? t('设备同步')
                : section === 'proxy'
                  ? t('网络代理')
                  : section === 'experience'
                    ? t('桌面')
                    : section === 'capture'
                      ? t('快捷收集')
                      : t(section === 'workspace' ? '工作目录' : 'MCP 连接')
            },
            category:
              section === 'experience'
                ? [category('general', '通用'), category('desktop', '桌面')]
                : section === 'workspace'
                  ? [category('workspace', '工作目录')]
                  : section === 'sync'
                    ? [category('workspace', '工作目录'), category('sync', '设备同步')]
                    : [
                        category('connections', '连接'),
                        section === 'proxy'
                          ? category('proxy', '网络代理')
                          : section === 'capture'
                            ? category('capture', '快捷收集')
                            : category('mcp', 'MCP 连接'),
                      ],
            component: markRaw(
              defineComponent({
                name: `DesktopSettings${section.charAt(0).toUpperCase()}${section.slice(1)}Entry`,
                setup: () => () => h(PlatformSettings, { section }),
              }),
            ),
          },
          true,
        ),
      )
    }
  } else if (options.syncSettings) {
    const SyncSettings = options.syncSettings
    entries.push(
      entry(
        {
          id: 'sync',
          get title() {
            return t('设备同步')
          },
          category: [category('workspace', '工作目录'), category('sync', '设备同步')],
          component: markRaw(
            defineComponent({
              name: 'SyncSettingsEntry',
              setup: () => () => h(SyncSettings),
            }),
          ),
        },
        true,
      ),
    )
  }
  entries.push(
    entry(
      {
        id: 'ai',
        get title() {
          return t('AI 制卡')
        },
        category: [category('tools', '工具'), category('ai', 'AI 制卡')],
        component: markRaw(AiCardSkill),
      },
      true,
    ),
  )
  entries.push(...createAppearanceSettings(options.scope))
  entries.push(
    entry(
      {
        id: 'about',
        get title() {
          return t('关于')
        },
        category: [category('about', '关于')],
        component: markRaw(createAboutSettingsComponent(options)),
      },
      true,
    ),
  )
  return entries
}
