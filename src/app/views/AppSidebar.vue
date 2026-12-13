<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, onUpdated, ref, shallowRef, watch } from 'vue'
import UPopover from '@nuxt/ui/components/Popover.vue'
import { Check, ChevronDown, ExternalLink, FolderOpen, PanelLeft, Repeat2 } from '@lucide/vue'
import { WorkspaceBrowser } from '@repeaty-platform'
import { navigationPreferences } from '../../navigation-preferences'
import { UiButton } from '../../components/ui'
import PluginNavigationIcon from '../../components/PluginNavigationIcon.vue'
import { version } from '../../../package.json'
import { t } from '../../i18n'
import { useOptionalNotifications } from '../../notifications'
import { useApplication } from '../context'
import { useNavigationItems, type NavigationGroup } from '../useNavigationItems'

const props = defineProps<{ collapsed: boolean; canToggle: boolean }>()
defineEmits<{ toggle: [] }>()

const { navigate, activeLibraryName, activeLibraryPath, activeLibraryId, recentLibraries } =
  useApplication()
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

const libraryMenuOpen = shallowRef(false)
const libraryName = computed(() => activeLibraryName?.value ?? '')
const libraryPath = computed(() => activeLibraryPath?.value ?? '')
const libraryId = computed(() => activeLibraryId?.value ?? '')
const recentList = computed(() => recentLibraries?.value ?? [])
const showLibrarySwitcher = computed(() =>
  Boolean(libraryName.value || recentList.value.length > 0 || WorkspaceBrowser),
)
const libraryLabel = computed(() => libraryName.value || t('打开学习库'))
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
      <UiButton
        v-if="canToggle"
        variant="ghost"
        icon
        class="sidebar-toggle"
        :aria-label="t(collapsed ? '展开侧栏' : '收起侧栏')"
        :title="t(collapsed ? '展开侧栏' : '收起侧栏')"
        :aria-expanded="!collapsed"
        aria-controls="primary-navigation"
        @click="$emit('toggle')"
        ><PanelLeft :size="17"
      /></UiButton>
      <a
        href="#"
        class="brand"
        :aria-label="t('Repeaty 首页')"
        @click.prevent="navigate('overview')"
        ><span class="brand-mark"><Repeat2 :size="18" :stroke-width="2.4" /></span
        ><span class="brand-name">repeaty<span class="brand-dot">.</span></span></a
      >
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
          <FolderOpen :size="15" class="sidebar-library-icon" aria-hidden="true" />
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
    <div class="sidebar-content">
      <nav ref="navigation" id="primary-navigation" class="main-nav" :aria-label="t('主导航')">
        <span ref="selection" class="sidebar-nav-selection" aria-hidden="true" />
        <template v-for="(item, index) in items" :key="item.id">
          <div
            v-if="index === 0 || items[index - 1]?.group !== item.group"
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
              'sidebar-help': item.id === 'help',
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
      <div class="version-links">
        <span class="version">v{{ version }}</span
        ><a
          href="https://github.com/KraHsu/repeaty"
          target="_blank"
          rel="noopener noreferrer"
          aria-label="GitHub"
          title="GitHub"
          ><ExternalLink :size="16" class="sidebar-footer-icon" aria-hidden="true" /><span
            class="sidebar-footer-label"
            >GitHub</span
          ></a
        >
      </div>
    </footer>
  </aside>
</template>
