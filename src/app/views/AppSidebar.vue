<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, onUpdated, ref, shallowRef, watch } from 'vue'
import UPopover from '@nuxt/ui/components/Popover.vue'
import {
  Check,
  ChevronDown,
  CircleHelp,
  ExternalLink,
  FolderOpen,
  Keyboard,
  PanelLeft,
  Repeat2,
} from '@lucide/vue'
import { WorkspaceBrowser } from '@repeaty-platform'
import { navigationPreferences } from '../../navigation-preferences'
import { UiButton } from '../../components/ui'
import PluginNavigationIcon from '../../components/PluginNavigationIcon.vue'
import { version } from '../../../package.json'
import { t } from '../../i18n'
import { desktopEdition } from '../../edition'
import { useOptionalInputCommands } from '../../input/controller'
import { useOptionalNotifications } from '../../notifications'
import { useApplication } from '../context'
import { useNavigationItems, type NavigationGroup } from '../useNavigationItems'
import { detectWindowPlatform, usesNativeWindowControls } from '../window-platform'

const props = defineProps<{ collapsed: boolean; canToggle: boolean }>()
const emit = defineEmits<{ toggle: [] }>()

const { navigate, modal, activeLibraryName, activeLibraryPath, activeLibraryId, recentLibraries } =
  useApplication()
const input = useOptionalInputCommands()
const notifications = useOptionalNotifications()
const {
  items,
  hasCustomOrder,
  pendingWorkspaceCount,
  hasWorkspaceDetectionError,
  syncBadgeText,
  syncHasAlert,
  itemIcon,
  usesPluginIcon,
} = useNavigationItems()

/** The desktop titlebar row doubles as a window drag handle (Tauri ignores it on the web). */
const dragRegion = desktopEdition ? 'deep' : undefined
/** macOS draws traffic lights over the first row, so the toggle moves next to the library. */
const nativeChrome = desktopEdition && usesNativeWindowControls(detectWindowPlatform())
const toggleLabel = computed(() => t(props.collapsed ? '展开侧栏' : '收起侧栏'))
/** Keyboard shortcuts and the repository live in the Help popover, not the navigation list. */
const sidebarItems = computed(() => items.value.filter((item) => item.id !== 'help'))
const helpMenuOpen = shallowRef(false)
const shortcutHint = computed(() => input?.bindings('app.shortcuts')[0] ?? 'Shift+?')

const libraryMenuOpen = shallowRef(false)
const libraryName = computed(() => activeLibraryName?.value ?? '')
const libraryPath = computed(() => activeLibraryPath?.value ?? '')
const libraryId = computed(() => activeLibraryId?.value ?? '')
const recentList = computed(() => recentLibraries?.value ?? [])
const showLibrarySwitcher = computed(() =>
  Boolean(libraryName.value || recentList.value.length > 0 || WorkspaceBrowser),
)
const libraryLabel = computed(() => libraryName.value || t('打开学习库'))
const libraryMonogram = computed(() => Array.from(libraryName.value.trim())[0]?.toUpperCase() ?? '')
const libraryAriaLabel = computed(() =>
  libraryName.value ? t('切换学习库：{name}', { name: libraryName.value }) : t('打开学习库'),
)
const libraryTooltip = computed(() => libraryPath.value || libraryAriaLabel.value)

function groupHeading(group: NavigationGroup): string {
  if (group === 'learning') return t('学习')
  if (group === 'library') return t('资料库')
  return t('系统')
}

async function switchToRecent(entry: { open: () => Promise<void> | void }) {
  libraryMenuOpen.value = false
  try {
    await entry.open()
  } catch (issue) {
    notifications?.notify(issue instanceof Error ? issue : String(issue), 'error', 'workspace')
  }
}

function manageLibraries() {
  libraryMenuOpen.value = false
  void navigate('workspace')
}

function openShortcuts() {
  helpMenuOpen.value = false
  modal.value = 'shortcuts'
}

// The macOS View menu and user-assigned shortcuts reuse this command.
let releaseSidebarCommand: (() => void) | undefined
try {
  releaseSidebarCommand = input?.register({
    id: 'app.sidebar',
    title: '切换侧栏',
    context: 'global',
    available: () => props.canToggle,
    execute: () => emit('toggle'),
  })
} catch {
  // A disposed input controller leaves the toolbar button as the only toggle.
}

const navigation = ref<HTMLElement>()
const selection = ref<HTMLElement>()
let observer: ResizeObserver | undefined
let rootObserver: MutationObserver | undefined
let narrowMedia: MediaQueryList | undefined
let resizeFrame: number | undefined
const observedElements = new Set<HTMLElement>()

function positionSelection() {
  const nav = navigation.value
  const background = selection.value
  if (!nav || !background) return
  const target = nav.querySelector<HTMLElement>('.nav-link[aria-current="page"]')
  if (!target?.offsetWidth || !target.offsetHeight) {
    background.removeAttribute('data-on')
    return
  }
  const firstFrame = !background.hasAttribute('data-on')
  if (firstFrame) background.style.transition = 'none'
  // Layout offsets ignore the button's brief pressed scale and remain stable
  // while the navigation scrolls. Vertical width follows the rail directly in CSS.
  background.style.transform = `translate(${target.offsetLeft}px, ${target.offsetTop}px)`
  background.style.setProperty('--selection-width', `${target.offsetWidth}px`)
  background.style.height = `${target.offsetHeight}px`
  background.setAttribute('data-on', '')
  if (firstFrame) {
    void background.offsetHeight
    background.style.transition = ''
  }
}

function updateSelection() {
  const tracked = new Set(
    navigation.value?.querySelectorAll<HTMLElement>('.nav-link, .sidebar-group-heading'),
  )
  for (const element of observedElements) {
    if (!tracked.has(element)) {
      observer?.unobserve(element)
      observedElements.delete(element)
    }
  }
  for (const element of tracked) {
    if (!observedElements.has(element)) {
      observer?.observe(element)
      observedElements.add(element)
    }
  }
  positionSelection()
}

function positionAfterResize() {
  if (resizeFrame !== undefined) cancelAnimationFrame(resizeFrame)
  // Chromium can report resize/media changes before applying the new CSS gap,
  // even in that frame's rAF. Cross the render boundary before measuring it.
  resizeFrame = requestAnimationFrame(() => {
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = undefined
      positionSelection()
    })
  })
}

onMounted(() => {
  observer = new ResizeObserver(positionSelection)
  if (navigation.value) observer.observe(navigation.value)
  updateSelection()
  // Responsive gaps can move links without resizing the links or navigation.
  // ResizeObserver alone does not report that positional change, and media-query
  // flips can settle after the initial resize event fires.
  window.addEventListener('resize', positionAfterResize)
  narrowMedia = window.matchMedia?.('(max-width: 720px)')
  narrowMedia?.addEventListener?.('change', positionAfterResize)
  if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
    rootObserver = new MutationObserver(positionAfterResize)
    rootObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['style', 'class'],
    })
  }
})

watch(() => [props.collapsed, props.canToggle] as const, positionAfterResize, { flush: 'post' })

onUpdated(updateSelection)

onBeforeUnmount(() => {
  releaseSidebarCommand?.()
  window.removeEventListener('resize', positionAfterResize)
  narrowMedia?.removeEventListener?.('change', positionAfterResize)
  narrowMedia = undefined
  rootObserver?.disconnect()
  rootObserver = undefined
  if (resizeFrame !== undefined) cancelAnimationFrame(resizeFrame)
  observer?.disconnect()
  observedElements.clear()
})
</script>

<template>
  <aside
    class="sidebar"
    :data-density="navigationPreferences.density"
    :data-always-labels="navigationPreferences.labels === 'always'"
    :data-custom-order="hasCustomOrder"
  >
    <div class="sidebar-tools">
      <div class="sidebar-titlebar" :data-tauri-drag-region="dragRegion">
        <UiButton
          v-if="canToggle && !nativeChrome"
          variant="ghost"
          icon
          class="sidebar-toggle"
          :aria-label="toggleLabel"
          :title="toggleLabel"
          :aria-expanded="!collapsed"
          aria-controls="primary-navigation"
          @click="$emit('toggle')"
          ><PanelLeft :size="17"
        /></UiButton>
      </div>
      <a
        href="#"
        class="brand"
        :aria-label="t('Repeaty 首页')"
        @click.prevent="navigate('overview')"
        ><span class="brand-mark"><Repeat2 :size="18" :stroke-width="2.4" /></span
        ><span class="brand-name">repeaty<span class="brand-dot">.</span></span></a
      >
      <div class="sidebar-switcher-row">
        <UiButton
          v-if="canToggle && nativeChrome"
          variant="ghost"
          icon
          class="sidebar-toggle"
          :aria-label="toggleLabel"
          :title="toggleLabel"
          :aria-expanded="!collapsed"
          aria-controls="primary-navigation"
          @click="$emit('toggle')"
          ><PanelLeft :size="17"
        /></UiButton>
        <UPopover
          v-if="showLibrarySwitcher"
          v-model:open="libraryMenuOpen"
          :modal="false"
          :content="{ side: 'bottom', align: 'start', sideOffset: 6 }"
          :ui="{ content: 'sidebar-library-popover' }"
        >
          <button
            type="button"
            class="sidebar-library-trigger"
            :aria-label="libraryAriaLabel"
            :title="libraryTooltip"
            :aria-expanded="libraryMenuOpen"
            aria-haspopup="dialog"
          >
            <span v-if="libraryMonogram" class="sidebar-library-monogram" aria-hidden="true">{{
              libraryMonogram
            }}</span>
            <FolderOpen v-else :size="15" class="sidebar-library-icon" aria-hidden="true" />
            <span class="sidebar-library-name">{{ libraryLabel }}</span>
            <ChevronDown :size="14" class="sidebar-library-chevron" aria-hidden="true" />
          </button>
          <template #content>
            <div class="sidebar-library-panel" role="region" :aria-label="t('切换学习库')">
              <div v-if="libraryName" class="sidebar-library-current">
                <span class="sidebar-library-eyebrow">{{ t('当前学习库') }}</span>
                <strong class="sidebar-library-current-name">{{ libraryName }}</strong>
                <span v-if="libraryPath" class="sidebar-library-path">{{ libraryPath }}</span>
              </div>
              <div v-if="recentList.length" class="sidebar-library-section">
                <span class="sidebar-library-eyebrow">{{ t('最近打开') }}</span>
                <ul class="sidebar-library-list">
                  <li v-for="entry in recentList" :key="entry.id || entry.path">
                    <button
                      type="button"
                      class="sidebar-library-item"
                      :class="{ 'is-current': libraryId && entry.id === libraryId }"
                      :aria-current="libraryId && entry.id === libraryId ? 'true' : undefined"
                      :title="entry.path"
                      @click="switchToRecent(entry)"
                    >
                      <span class="sidebar-library-item-copy">
                        <span class="sidebar-library-item-name">{{ entry.name }}</span>
                        <span class="sidebar-library-item-path">{{ entry.path }}</span>
                      </span>
                      <Check
                        v-if="libraryId && entry.id === libraryId"
                        :size="14"
                        aria-hidden="true"
                      />
                    </button>
                  </li>
                </ul>
              </div>
              <div class="sidebar-library-footer">
                <button type="button" class="sidebar-library-manage" @click="manageLibraries">
                  <FolderOpen :size="14" aria-hidden="true" />
                  <span>{{ t('管理学习库…') }}</span>
                </button>
              </div>
            </div>
          </template>
        </UPopover>
      </div>
    </div>
    <div class="sidebar-content">
      <nav ref="navigation" id="primary-navigation" class="main-nav" :aria-label="t('主导航')">
        <span ref="selection" class="sidebar-nav-selection" aria-hidden="true" />
        <template v-for="(item, index) in sidebarItems" :key="item.id">
          <div
            v-if="index === 0 || sidebarItems[index - 1]?.group !== item.group"
            class="sidebar-group-heading"
            :data-group="item.group"
            aria-hidden="true"
          >
            {{ groupHeading(item.group) }}
          </div>
          <UiButton
            variant="ghost"
            class="nav-link text-(--muted) hover:bg-(--app-nav-hover)"
            :class="{
              active: item.selected,
              'bg-transparent text-(--app-nav-ink) hover:bg-transparent': item.selected,
              'workspace-nav': item.id === 'workspace',
              'settings-nav': item.id === 'settings',
              'plugin-nav-link': !!item.pluginId,
            }"
            :aria-current="item.selected ? 'page' : undefined"
            :aria-label="t(item.label)"
            :aria-description="item.description ? t(item.description) : undefined"
            :title="item.description ? `${t(item.label)} · ${t(item.description)}` : t(item.label)"
            :data-plugin-page="item.pluginId ? `${item.pluginId}/${item.pageId}` : undefined"
            :data-navigation-id="item.id"
            @click="item.action()"
          >
            <span v-if="usesPluginIcon(item)" class="plugin-nav-icon" aria-hidden="true"
              ><PluginNavigationIcon :component="item.icon"
            /></span>
            <component :is="itemIcon(item)" v-else :size="16" aria-hidden="true" />
            <span class="nav-label">{{ t(item.label) }}</span>
            <span
              v-if="item.id === 'workspace' && pendingWorkspaceCount"
              class="nav-count"
              aria-hidden="true"
              >{{ pendingWorkspaceCount }}</span
            >
            <span
              v-else-if="item.id === 'workspace' && hasWorkspaceDetectionError"
              class="nav-count nav-count--warning"
              aria-hidden="true"
              >!</span
            >
            <span
              v-else-if="item.id === 'settings' && syncBadgeText"
              class="nav-count"
              :class="{ 'nav-count--warning': syncHasAlert }"
              aria-hidden="true"
              >{{ syncBadgeText }}</span
            >
          </UiButton>
        </template>
      </nav>
    </div>
    <footer class="sidebar-bottom">
      <UPopover
        v-model:open="helpMenuOpen"
        :modal="false"
        :content="{ side: 'top', align: 'start', sideOffset: 6 }"
        :ui="{ content: 'sidebar-help-popover' }"
      >
        <button
          type="button"
          class="sidebar-help"
          :aria-label="t('帮助')"
          :title="t('帮助')"
          :aria-expanded="helpMenuOpen"
          aria-haspopup="dialog"
        >
          <CircleHelp :size="16" aria-hidden="true" />
          <span class="sidebar-help-label">{{ t('帮助') }}</span>
          <span class="version">v{{ version }}</span>
        </button>
        <template #content>
          <div class="sidebar-help-panel" role="region" :aria-label="t('帮助')">
            <button
              type="button"
              class="sidebar-help-item"
              :aria-keyshortcuts="shortcutHint"
              @click="openShortcuts"
            >
              <Keyboard :size="15" aria-hidden="true" />
              <span class="sidebar-help-item-label">{{ t('快捷键') }}</span>
              <kbd class="sidebar-help-kbd" aria-hidden="true">{{ shortcutHint }}</kbd>
            </button>
            <a
              class="sidebar-help-item"
              href="https://github.com/KraHsu/repeaty"
              target="_blank"
              rel="noopener noreferrer"
              @click="helpMenuOpen = false"
            >
              <ExternalLink :size="15" aria-hidden="true" />
              <span class="sidebar-help-item-label">{{ t('GitHub 仓库') }}</span>
            </a>
            <p class="sidebar-help-version">Repeaty v{{ version }}</p>
          </div>
        </template>
      </UPopover>
    </footer>
  </aside>
</template>
