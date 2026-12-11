<script setup lang="ts">
import { onBeforeUnmount, onMounted, onUpdated, ref } from 'vue'
import { ExternalLink, PanelLeft, Repeat2 } from '@lucide/vue'
import { navigationPreferences } from '../../navigation-preferences'
import { UiButton } from '../../components/ui'
import PluginNavigationIcon from '../../components/PluginNavigationIcon.vue'
import { version } from '../../../package.json'
import { t } from '../../i18n'
import { useApplication } from '../context'
import { useNavigationItems } from '../useNavigationItems'

defineProps<{ collapsed: boolean; canToggle: boolean }>()
defineEmits<{ toggle: [] }>()

const { navigate } = useApplication()
const {
  items,
  hasCustomOrder,
  pendingWorkspaceCount,
  hasWorkspaceDetectionError,
  itemIcon,
  usesPluginIcon,
} = useNavigationItems()

const navigation = ref<HTMLElement>()
const selection = ref<HTMLElement>()
let observer: ResizeObserver | undefined
let resizeFrame: number | undefined
const observedLinks = new Set<HTMLElement>()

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
  const links = new Set(navigation.value?.querySelectorAll<HTMLElement>('.nav-link'))
  for (const link of observedLinks) {
    if (!links.has(link)) {
      observer?.unobserve(link)
      observedLinks.delete(link)
    }
  }
  for (const link of links) {
    if (!observedLinks.has(link)) {
      observer?.observe(link)
      observedLinks.add(link)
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
  // ResizeObserver alone does not report that positional change.
  window.addEventListener('resize', positionAfterResize)
})

onUpdated(updateSelection)

onBeforeUnmount(() => {
  window.removeEventListener('resize', positionAfterResize)
  if (resizeFrame !== undefined) cancelAnimationFrame(resizeFrame)
  observer?.disconnect()
  observedLinks.clear()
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
    </div>
    <div class="sidebar-content">
      <nav ref="navigation" id="primary-navigation" class="main-nav" :aria-label="t('主导航')">
        <span ref="selection" class="sidebar-nav-selection" aria-hidden="true" />
        <template v-for="(item, index) in items" :key="item.id">
          <div
            v-if="
              !hasCustomOrder &&
              ((item.group === 'learning' && index === 0) ||
                (item.group === 'management' && items[index - 1]?.group !== 'management'))
            "
            class="sidebar-group-heading"
            :data-group="item.group"
            aria-hidden="true"
          >
            {{ item.group === 'learning' ? t('学习') : t('资料与管理') }}
          </div>
          <UiButton
            variant="ghost"
            class="nav-link text-(--muted) hover:bg-(--app-nav-hover)"
            :class="{
              active: item.selected,
              'bg-transparent text-(--app-nav-ink) hover:bg-transparent': item.selected,
              'workspace-nav': item.id === 'workspace',
              'plugin-nav-link': !!item.pluginId,
              'nav-utility-start':
                !hasCustomOrder &&
                item.group === 'utility' &&
                items[index - 1]?.group !== 'utility',
              'sidebar-help': item.id === 'help',
            }"
            :aria-current="item.selected ? 'page' : undefined"
            :aria-label="t(item.label)"
            :aria-description="item.description ? t(item.description) : undefined"
            :title="t(item.label)"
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
              class="nav-count"
              aria-hidden="true"
              >!</span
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
