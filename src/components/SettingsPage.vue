<script setup lang="ts">
import { computed, ref, shallowRef, useId, watch, type Component } from 'vue'
import { useMediaQuery } from '@vueuse/core'
import {
  Bell,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Folder,
  Globe,
  Info,
  Keyboard,
  Languages,
  Layers,
  ListOrdered,
  Palette,
  Plug,
  Puzzle,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Wrench,
} from '@lucide/vue'
import { t } from '../i18n'
import { desktopEdition } from '../edition'
import { usePlugins } from '../plugins'
import { usePluginManager } from '../plugins/manager'
import { useOptionalShellBridge } from '../app/shell-bridge'
import { createApplicationSettings, resolveSettingsCategoryAlias } from '../settings/application'
import { buildSettingsCategories, collectSettingsCategoryEntries } from '../settings/categories'
import type { SettingsCategoryNode, SettingsContribution, SettingsEntry } from '../settings/types'
import SettingsContent from './SettingsContent.vue'
import AppPage from './AppPage.vue'
import BranchedMenu from './ui/BranchedMenu.vue'
import { UiButton, UiInput, UiSelect } from './ui'
import '../styles/settings-plugins.css'

const props = defineProps<{
  focusPlugin?: string
  focusCategory?: string
  focusCategoryToken?: number
  platformSettings?: Component
  syncSettings?: Component
  updateReady?: boolean
  busy?: boolean
}>()
const emit = defineEmits<{ pluginDetails: [id: string]; applyUpdate: [] }>()
const { installedPlugins, pluginEnabled } = usePlugins()
const { pluginScope } = usePluginManager()
const shellBridge = useOptionalShellBridge()
const selected = ref('general')
const focusOwner = ref<string>()
const domId = `settings-${useId()}`
const cached = new WeakMap<SettingsContribution, SettingsEntry>()
function configurePlugin(id: string) {
  const entry = entries.value.find((entry) => entry.pluginId === id)
  if (!entry) return
  selected.value = (entry.contribution.category ?? [{ id: 'general' }])
    .map(({ id }) => id)
    .join('.')
  focusOwner.value = id
}
function showPluginDetails(id: string) {
  emit('pluginDetails', id)
}
function applicationEntries() {
  return createApplicationSettings({
    scope: () => pluginScope.value,
    platformSettings: props.platformSettings,
    syncSettings: props.syncSettings,
    offlineUpdateReady: () => Boolean(props.updateReady),
    applyOfflineUpdate: () => emit('applyUpdate'),
    busy: () => Boolean(props.busy),
  })
}
const builtins = shallowRef(applicationEntries())
watch(
  () => pluginScope.value,
  () => {
    builtins.value = applicationEntries()
  },
)
const entries = computed(() => [
  ...builtins.value,
  ...installedPlugins
    .filter(({ plugin }) => pluginEnabled(plugin.id))
    .flatMap((installation) =>
      (installation.settings ?? []).map((contribution) => {
        const previous = cached.get(contribution)
        if (previous?.scope === pluginScope.value) return previous
        const scope = pluginScope.value
        const entry: SettingsEntry = {
          ownerId: `plugin:${installation.plugin.id}`,
          pluginId: installation.plugin.id,
          contribution,
          scope,
          isCurrent: () =>
            scope === pluginScope.value &&
            installedPlugins.includes(installation) &&
            pluginEnabled(installation.plugin.id) &&
            !!installation.settings?.includes(contribution),
        }
        cached.set(contribution, entry)
        return entry
      }),
    ),
])
const categories = computed(() => {
  const roots = buildSettingsCategories(entries.value, [{ id: 'general', title: t('通用') }], {
    general: t('通用'),
    'general.appearance': t('界面'),
    'general.notifications': t('通知'),
    'general.language': t('语言'),
    'general.search': t('搜索'),
    study: t('学习'),
    'study.review': t('复习'),
    'study.reading': t('阅读'),
    workspace: t('学习库'),
    'workspace.sync': t('设备同步'),
    connections: t('连接'),
    'connections.mcp': t('MCP 连接'),
    'connections.capture': t('快捷收集'),
    'connections.sync': t('设备同步'),
    'connections.proxy': t('网络代理'),
    tools: t('工具'),
    'tools.ai': t('AI 制卡'),
    about: t('关于'),
  })
  const order: Record<string, number> = {
    general: 0,
    study: 10,
    workspace: 20,
    connections: 30,
    tools: 40,
    about: 90,
  }
  const rank = (key: string) => (Object.hasOwn(order, key) ? order[key]! : 50)
  return roots.sort((first, second) => rank(first.key) - rank(second.key))
})
function flatten(
  nodes: readonly SettingsCategoryNode[],
  depth = 0,
): { node: SettingsCategoryNode; depth: number }[] {
  return nodes.flatMap((node) => [{ node, depth }, ...flatten(node.children, depth + 1)])
}
const navigation = computed(() => flatten(categories.value))
const categoryOptions = computed(() =>
  navigation.value.map(({ node }) => ({
    value: node.key,
    label: node.key
      .split('.')
      .map(
        (_, index, path) =>
          navigation.value.find(
            ({ node: ancestor }) => ancestor.key === path.slice(0, index + 1).join('.'),
          )?.node.title,
      )
      .filter(Boolean)
      .join(' / '),
  })),
)
const narrowViewport = useMediaQuery('(max-width: 720px)')
const wideViewport = useMediaQuery('(min-width: 721px)')
const isMobile = computed(() => !desktopEdition && narrowViewport.value && !wideViewport.value)
const mobileDetailOpen = ref(false)
const mobileSearch = ref('')

type MobileCategoryRow = {
  node: SettingsCategoryNode
  title: string
  isPluginOnly: boolean
  searchableText: string
}
type MobileCategoryGroup = {
  key: string
  title: string
  rows: MobileCategoryRow[]
}

function buildMobileRow(node: SettingsCategoryNode, title: string): MobileCategoryRow {
  const nodeEntries = collectSettingsCategoryEntries(node)
  const isPluginOnly =
    nodeEntries.length > 0 && nodeEntries.every((entry) => Boolean(entry.pluginId))
  const searchableText = [
    node.key,
    title,
    ...nodeEntries.flatMap((entry) => [
      entry.contribution.title ?? '',
      entry.contribution.description ?? '',
      ...(entry.contribution.fields ?? []).map((field) => field.label),
    ]),
  ]
    .join(' ')
    .toLocaleLowerCase()
  return { node, title, isPluginOnly, searchableText }
}

const mobileGroups = computed<MobileCategoryGroup[]>(() => {
  const search = mobileSearch.value.trim().toLocaleLowerCase()
  const groups: MobileCategoryGroup[] = []
  for (const root of categories.value) {
    const rows: MobileCategoryRow[] = []
    if (root.children.length > 0) {
      if (root.entries.length > 0) rows.push(buildMobileRow(root, root.title))
      for (const { node, depth } of flatten(root.children, 0)) {
        const label =
          depth === 0
            ? node.title
            : node.key
                .split('.')
                .slice(1)
                .map(
                  (_, index, path) =>
                    navigation.value.find(
                      ({ node: ancestor }) =>
                        ancestor.key === `${root.key}.${path.slice(0, index + 1).join('.')}`,
                    )?.node.title,
                )
                .filter(Boolean)
                .join(' / ')
        rows.push(buildMobileRow(node, label || node.title))
      }
    } else {
      rows.push(buildMobileRow(root, root.title))
    }
    const filteredRows = search
      ? rows.filter(
          (row) =>
            root.title.toLocaleLowerCase().includes(search) || row.searchableText.includes(search),
        )
      : rows
    if (filteredRows.length > 0) {
      groups.push({ key: root.key, title: root.title, rows: filteredRows })
    }
  }
  return groups
})

function categoryIcon(key: string, isPluginOnly: boolean): Component {
  if (isPluginOnly) return Puzzle
  if (key.includes('appearance')) return Palette
  if (key.includes('notifications')) return Bell
  if (key.includes('input')) return Keyboard
  if (key.includes('language')) return Languages
  if (key.includes('search')) return Search
  if (key.includes('reading')) return BookOpen
  if (key.includes('queue')) return ListOrdered
  if (key.includes('review') || key === 'study') return Layers
  if (key.includes('mcp')) return Plug
  if (key.includes('sync')) return RefreshCw
  if (key.includes('proxy')) return Globe
  if (key.includes('workspace')) return Folder
  if (key.includes('ai') || key === 'tools') return Wrench
  if (key === 'about') return Info
  return SlidersHorizontal
}

function categoryTone(key: string, isPluginOnly: boolean): 'accent' | 'info' | 'warn' | 'gray' {
  if (isPluginOnly) return 'accent'
  if (key.includes('notifications')) return 'warn'
  if (key.startsWith('connections')) return 'info'
  if (
    key.startsWith('workspace') ||
    key.startsWith('tools') ||
    key.startsWith('about') ||
    key.includes('input')
  )
    return 'gray'
  return 'accent'
}

const active = computed(
  () => navigation.value.find(({ node }) => node.key === selected.value)?.node,
)
const visible = computed(() => (active.value ? collectSettingsCategoryEntries(active.value) : []))
watch(navigation, (items) => {
  if (!items.some(({ node }) => node.key === selected.value)) {
    selected.value = items[0]?.node.key ?? ''
    focusOwner.value = undefined
    mobileDetailOpen.value = false
  }
})
watch(isMobile, (mobile, wasMobile) => {
  if (!mobile) {
    mobileDetailOpen.value = false
    mobileSearch.value = ''
    return
  }
  if (wasMobile === false && active.value) {
    mobileDetailOpen.value = true
  }
})
watch(
  () => pluginScope.value,
  () => {
    mobileDetailOpen.value = false
    mobileSearch.value = ''
  },
)
function selectCategory(key: string) {
  selected.value = key
  focusOwner.value = undefined
  if (key !== 'workspace.sync') shellBridge?.clearPendingSyncConflicts?.()
}
function openMobileCategory(key: string) {
  selectCategory(key)
  mobileDetailOpen.value = true
}
function closeMobileDetail() {
  mobileDetailOpen.value = false
  shellBridge?.clearPendingSyncConflicts?.()
}
let handledTarget: string | undefined
let handledCategory: string | undefined
let handledCategoryToken: number | undefined
watch(
  [() => props.focusCategory, () => props.focusCategoryToken, navigation],
  ([key, token]) => {
    if (!key) {
      handledCategory = undefined
      handledCategoryToken = undefined
      return
    }
    const aliased = resolveSettingsCategoryAlias(key)
    const target = navigation.value.some(({ node }) => node.key === aliased)
      ? aliased
      : navigation.value.some(({ node }) => node.key === key)
        ? key
        : undefined
    if (target && (key !== handledCategory || token !== handledCategoryToken)) {
      selectCategory(target)
      if (isMobile.value) mobileDetailOpen.value = true
      handledCategory = key
      handledCategoryToken = token
    }
  },
  { immediate: true },
)
watch(
  [() => props.focusPlugin, entries],
  ([id]) => {
    if (!id) {
      handledTarget = undefined
      return
    }
    if (id !== handledTarget && entries.value.some((entry) => entry.pluginId === id)) {
      configurePlugin(id)
      if (isMobile.value) mobileDetailOpen.value = true
      handledTarget = id
    }
  },
  { immediate: true },
)
</script>

<template>
  <AppPage
    class="settings-page"
    :class="{
      'settings-mobile-root-active': isMobile && !mobileDetailOpen,
      'settings-mobile-detail-active': isMobile && mobileDetailOpen,
    }"
    :title="isMobile && mobileDetailOpen ? undefined : t('设置')"
    :description="t('管理软件和插件的偏好设置。')"
  >
    <div v-if="isMobile" class="settings-mobile-stack">
      <div v-if="!mobileDetailOpen" class="settings-mobile-root">
        <div class="settings-mobile-search">
          <UiInput
            v-model="mobileSearch"
            type="search"
            icon="i-lucide-search"
            :aria-label="t('搜索')"
            :placeholder="t('搜索')"
          />
        </div>
        <div v-if="mobileGroups.length" class="settings-mobile-groups">
          <section v-for="group in mobileGroups" :key="group.key" class="settings-mobile-section">
            <h2 class="settings-mobile-group-label">{{ group.title }}</h2>
            <ul class="settings-mobile-group">
              <li v-for="row in group.rows" :key="row.node.key" class="settings-mobile-item">
                <button
                  type="button"
                  class="settings-mobile-row"
                  :data-category-key="row.node.key"
                  :aria-current="selected === row.node.key ? 'true' : undefined"
                  @click="openMobileCategory(row.node.key)"
                >
                  <span
                    class="settings-mobile-tile"
                    :data-tone="categoryTone(row.node.key, row.isPluginOnly)"
                    aria-hidden="true"
                  >
                    <component :is="categoryIcon(row.node.key, row.isPluginOnly)" :size="17" />
                  </span>
                  <span class="settings-mobile-row__title">{{ row.title }}</span>
                  <span v-if="row.isPluginOnly" class="settings-mobile-plugin-tag">{{
                    t('插件')
                  }}</span>
                  <ChevronRight :size="18" class="settings-mobile-row__chev" aria-hidden="true" />
                </button>
              </li>
            </ul>
          </section>
        </div>
        <p v-else class="settings-mobile-empty" role="status">
          {{ t('此分类暂时没有可配置的选项。') }}
        </p>
      </div>

      <template v-else>
        <header class="settings-mobile-detail-header">
          <UiButton
            variant="ghost"
            type="button"
            class="settings-mobile-back"
            :aria-label="t('返回')"
            @click="closeMobileDetail"
          >
            <ChevronLeft :size="20" aria-hidden="true" />
            <span>{{ t('设置') }}</span>
          </UiButton>
          <h2 :id="`${domId}-panel-title`" class="settings-mobile-detail-title">
            {{ active?.title }}
          </h2>
        </header>
        <section
          :id="`${domId}-content`"
          class="settings-panel settings-mobile-detail"
          role="group"
          :aria-labelledby="`${domId}-panel-title`"
        >
          <SettingsContent
            :key="selected"
            :entries="visible"
            :scope="pluginScope"
            :focus-owner="focusOwner"
            @details="showPluginDetails"
          />
        </section>
      </template>
    </div>

    <div v-else class="settings-layout">
      <div class="settings-mobile-category">
        <label :for="`${domId}-mobile-category`">{{ t('设置分类') }}</label>
        <UiSelect
          :id="`${domId}-mobile-category`"
          :aria-label="t('设置分类')"
          :model-value="selected"
          :items="categoryOptions"
          @update:model-value="selectCategory"
        />
      </div>
      <BranchedMenu
        class="settings-categories"
        :items="categories"
        :model-value="selected"
        :label="t('设置分类')"
        :id-prefix="domId"
        :controls="`${domId}-content`"
        @update:model-value="selectCategory"
      />
      <section
        :id="`${domId}-content`"
        class="settings-panel"
        role="group"
        :aria-labelledby="`${domId}-panel-title`"
      >
        <header class="settings-panel-heading">
          <h2 :id="`${domId}-panel-title`">{{ active?.title }}</h2>
        </header>
        <SettingsContent
          :key="selected"
          :entries="visible"
          :scope="pluginScope"
          :focus-owner="focusOwner"
          @details="showPluginDetails"
        />
      </section>
    </div>
  </AppPage>
</template>
<style scoped>
.settings-page {
  container-type: inline-size;
}
.settings-layout {
  display: grid;
  grid-template-columns: minmax(10.5rem, 12.5rem) minmax(0, 1fr);
  align-items: start;
  gap: 1.75rem;
}
/* macOS System Settings: the category list rests on the page canvas, not inside a card. */
.settings-categories {
  position: sticky;
  top: 1rem;
  max-height: calc(100dvh - var(--desktop-titlebar-height, 0px) - 2rem);
  overflow: auto;
  min-width: 0;
  padding: 0;
  border: 0;
  background: transparent;
}
.settings-page > :deep(.app-page-header) {
  margin-bottom: 1rem;
}
.settings-panel {
  min-width: 0;
}
@container (max-width: 50rem) {
  .settings-layout {
    grid-template-columns: 8rem minmax(0, 1fr);
    gap: 1rem;
  }
}
@container (max-width: 40rem) {
  .settings-layout {
    grid-template-columns: minmax(0, 1fr);
    gap: 1.5rem;
  }
  .settings-categories {
    display: none;
  }
  .settings-mobile-category {
    display: grid;
    gap: 0.5rem;
  }
}
</style>
