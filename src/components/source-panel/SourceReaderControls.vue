<script setup lang="ts">
import { computed } from 'vue'
import { ChevronDown, ChevronLeft, Ellipsis, PanelRight } from '@lucide/vue'
import UDropdownMenu, { type DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue'
import { UiButton } from '../ui'
import UiStatus from '../ui/UiStatus.vue'
import { duration, locale, t } from '../../i18n'
import type { Source, SourceQueueAction } from '../../core/source-data'
import type { SourceQueueState } from '../../core/source-queue'
import { formatReadingDate } from './constants'
import { formatFullDateTime, formatSmartDateTime } from '../../core/format-time'

const props = defineProps<{
  source: Source
  ancestry: readonly { source: Source }[]
  queueState?: SourceQueueState
  mobileReaderActive: boolean
  contextOpen: boolean
  mobileActionsOpen: boolean
  inRound: boolean
  hasSession: boolean
  hasWorkbench: boolean
  editingContent: boolean
  editableText: boolean
  readerReady: boolean
  busy: boolean
  savingReading: boolean
  moving: boolean
  arranging: boolean
  loading: boolean
  hasError: boolean
  exporting: boolean
  savingDetails: boolean
  canMove: boolean
  /** Configurable reading-toolbar actions (Markdown source, export original, plugins). */
  toolActions?: readonly { id: string; title: string; disabled?: boolean }[]
}>()

const emit = defineEmits<{
  closeMobileReader: []
  openMobileContext: []
  openMobileActions: []
  toggleContext: []
  selectAncestry: [source: Source]
  beginEdit: []
  openDetails: []
  openVersions: []
  restartReader: []
  download: []
  openDelete: []
  openReadSchedule: []
  openDefer: []
  openIntervalReset: []
  arrange: [action: SourceQueueAction]
  runToolAction: [id: string]
}>()

const queueStateLabel = computed(() => {
  if (props.queueState === 'archived') return t('已归档')
  if (props.source.queue)
    return t('安排于 {date}', {
      date: formatReadingDate(props.source.queue.availableOn, locale.value),
    })
  return t('待阅读')
})

const queueStatusTone = computed<'success' | 'neutral'>(() =>
  props.queueState === 'ready' ? 'success' : 'neutral',
)

const hasInterval = computed(() =>
  Boolean(props.source.readingIntervalDays || props.source.adaptiveReading),
)

const intervalText = computed(() => {
  const days = props.source.adaptiveReading?.intervalDays ?? props.source.readingIntervalDays
  return days ? duration(days, 'day') : ''
})

const scheduleDisabled = computed(() => props.busy || props.arranging || props.moving)

const scheduleMenuItems = computed<DropdownMenuItem[][]>(() => {
  const primaryGroup: DropdownMenuItem[] = []
  if (props.queueState !== 'archived') {
    if (props.queueState !== 'ready') {
      primaryGroup.push({
        label: t('加入待阅读'),
        icon: 'i-lucide-book-open',
        disabled: scheduleDisabled.value,
        onSelect: () => emit('arrange', { type: 'restore' }),
      })
    }
    primaryGroup.push(
      {
        label: t('稍后阅读'),
        icon: 'i-lucide-calendar-clock',
        disabled: scheduleDisabled.value,
        onSelect: () => emit('openDefer'),
      },
      {
        label: t('归档材料'),
        icon: 'i-lucide-archive',
        disabled: scheduleDisabled.value,
        onSelect: () => emit('arrange', { type: 'archive' }),
      },
    )
  }

  const groups: DropdownMenuItem[][] = []
  if (primaryGroup.length) groups.push(primaryGroup)
  if (hasInterval.value) {
    groups.push([
      {
        label: t('重置间隔'),
        icon: 'i-lucide-rotate-ccw',
        disabled: scheduleDisabled.value,
        onSelect: () => emit('openIntervalReset'),
      },
    ])
  }
  return groups
})

const materialMenuItems = computed<DropdownMenuItem[][]>(() => {
  const manageGroup: DropdownMenuItem[] = []
  if (props.hasWorkbench && !props.hasSession && !props.editingContent && props.editableText) {
    manageGroup.push({
      label: t('编辑正文'),
      icon: 'i-lucide-file-pen-line',
      disabled: props.busy || props.moving || props.loading || props.hasError,
      onSelect: () => emit('beginEdit'),
    })
  }
  manageGroup.push({
    label: t('编辑材料信息'),
    icon: 'i-lucide-pencil',
    disabled:
      props.busy ||
      props.moving ||
      props.arranging ||
      props.exporting ||
      props.savingDetails ||
      props.editingContent,
    onSelect: () => emit('openDetails'),
  })
  if (props.source.versions?.length) {
    manageGroup.push({
      label: t('历史版本'),
      icon: 'i-lucide-history',
      disabled: props.busy || props.moving,
      onSelect: () => emit('openVersions'),
    })
  }
  manageGroup.push(
    {
      label: t('从头阅读'),
      icon: 'i-lucide-rotate-ccw',
      disabled: props.busy || !props.readerReady,
      onSelect: () => emit('restartReader'),
    },
    {
      label: t('导出原文'),
      icon: 'i-lucide-download',
      disabled: props.loading || props.hasError || props.exporting,
      onSelect: () => emit('download'),
    },
  )

  const destructiveGroup: DropdownMenuItem[] = [
    {
      label: t('删除材料'),
      icon: 'i-lucide-trash-2',
      color: 'error',
      disabled: (props.busy && !props.savingReading) || props.exporting || props.moving,
      onSelect: () => emit('openDelete'),
    },
  ]

  const toolGroup: DropdownMenuItem[] = (props.toolActions ?? []).map((action) => ({
    label: action.title,
    icon: TOOL_ICONS[action.id] ?? 'i-lucide-puzzle',
    disabled: action.disabled,
    onSelect: () => emit('runToolAction', action.id),
  }))

  return toolGroup.length
    ? [toolGroup, manageGroup, destructiveGroup]
    : [manageGroup, destructiveGroup]
})

const TOOL_ICONS: Record<string, string> = {
  'material.copy': 'i-lucide-copy',
  'material.excerpt': 'i-lucide-bookmark-plus',
  'material.card': 'i-lucide-square-plus',
  'material.cloze': 'i-lucide-brackets',
  'material.annotation': 'i-lucide-message-square-plus',
  'material.share': 'i-lucide-send',
  'material.preview': 'i-lucide-file-code',
  'material.export': 'i-lucide-file-down',
}

const savedAt = computed(() => formatSmartDateTime(props.source.createdAt))
const savedAtFull = computed(() => formatFullDateTime(props.source.createdAt))
</script>

<template>
  <header v-if="mobileReaderActive" class="source-mobile-reader-header">
    <UiButton
      variant="ghost"
      type="button"
      class="source-mobile-back"
      :disabled="busy || moving || arranging"
      :aria-label="t('返回材料')"
      @click="emit('closeMobileReader')"
    >
      <ChevronLeft :size="20" aria-hidden="true" />
      <span>{{ t('返回材料') }}</span>
    </UiButton>
    <span class="source-mobile-reader-title">{{ source.title }}</span>
    <div class="source-mobile-header-tools">
      <UiButton
        variant="ghost"
        type="button"
        class="source-mobile-icon-btn"
        :aria-expanded="contextOpen"
        :aria-label="t('上下文')"
        @click="emit('openMobileContext')"
      >
        <PanelRight :size="19" aria-hidden="true" />
      </UiButton>
      <UiButton
        variant="ghost"
        type="button"
        class="source-mobile-icon-btn"
        :aria-expanded="mobileActionsOpen"
        :aria-label="t('更多操作')"
        @click="emit('openMobileActions')"
      >
        <Ellipsis :size="20" aria-hidden="true" />
      </UiButton>
    </div>
  </header>

  <header class="source-reader-heading">
    <div class="source-reader-identity">
      <nav v-if="ancestry.length > 1" class="source-ancestry" :aria-label="t('出处路径')">
        <template v-for="entry in ancestry" :key="entry.source.id">
          <span v-if="entry.source.id === source.id" aria-current="page">{{
            entry.source.title
          }}</span>
          <UiButton
            v-else
            variant="ghost"
            type="button"
            :disabled="busy || moving"
            @click="emit('selectAncestry', entry.source)"
          >
            {{ entry.source.title }}
          </UiButton>
        </template>
      </nav>
      <div class="source-title-row">
        <h2>{{ source.title }}</h2>
        <UiStatus v-if="source.kind === 'excerpt'" tone="success">{{ t('摘录') }}</UiStatus>
      </div>
      <div class="source-meta-row">
        <UiStatus :tone="queueStatusTone" class="source-state-chip">{{ queueStateLabel }}</UiStatus>
        <time class="source-meta-item" :datetime="source.createdAt" :title="savedAtFull">
          {{ t('保存于 {date}', { date: savedAt }) }}
        </time>
        <span v-if="intervalText" class="source-meta-item">
          {{ t('上次间隔：{interval}', { interval: intervalText }) }}
        </span>
        <a
          v-if="source.url"
          class="source-meta-link"
          :href="source.url"
          :title="source.url"
          target="_blank"
          rel="noopener noreferrer"
          >{{ source.url }}</a
        >
      </div>
    </div>

    <div class="source-actions source-header-actions">
      <UiButton
        v-if="inRound"
        variant="ghost"
        type="button"
        :aria-expanded="contextOpen"
        @click="emit('toggleContext')"
      >
        {{ t('上下文') }}
      </UiButton>
      <div
        v-if="queueState !== 'archived'"
        class="source-split-action"
        role="group"
        :aria-label="t('阅读安排')"
      >
        <UiButton
          variant="primary"
          type="button"
          class="source-split-primary"
          :disabled="!canMove"
          @click="emit('openReadSchedule')"
        >
          {{ t('读完 · 安排下次') }}
        </UiButton>
        <UDropdownMenu
          :items="scheduleMenuItems"
          :content="{
            align: 'end',
            onEscapeKeyDown: (event: KeyboardEvent) => event.stopPropagation(),
          }"
        >
          <UiButton
            variant="primary"
            type="button"
            icon
            class="source-split-trigger"
            :aria-label="t('更多阅读安排')"
            :disabled="scheduleDisabled"
          >
            <ChevronDown :size="16" aria-hidden="true" />
          </UiButton>
        </UDropdownMenu>
      </div>
      <div v-else class="source-split-action" role="group" :aria-label="t('阅读安排')">
        <UiButton
          variant="primary"
          type="button"
          :class="{ 'source-split-primary': hasInterval }"
          :disabled="scheduleDisabled"
          @click="emit('arrange', { type: 'restore' })"
        >
          {{ t('加入待阅读') }}
        </UiButton>
        <UDropdownMenu
          v-if="hasInterval"
          :items="scheduleMenuItems"
          :content="{
            align: 'end',
            onEscapeKeyDown: (event: KeyboardEvent) => event.stopPropagation(),
          }"
        >
          <UiButton
            variant="primary"
            type="button"
            icon
            class="source-split-trigger"
            :aria-label="t('更多阅读安排')"
            :disabled="scheduleDisabled"
          >
            <ChevronDown :size="16" aria-hidden="true" />
          </UiButton>
        </UDropdownMenu>
      </div>
      <UDropdownMenu
        :items="materialMenuItems"
        :content="{
          align: 'end',
          onEscapeKeyDown: (event: KeyboardEvent) => event.stopPropagation(),
        }"
      >
        <UiButton
          variant="ghost"
          type="button"
          icon
          class="source-more-menu"
          :aria-label="t('材料操作')"
          :disabled="busy && !savingReading"
        >
          <Ellipsis :size="18" aria-hidden="true" />
        </UiButton>
      </UDropdownMenu>
    </div>
  </header>
</template>

<style scoped>
.source-mobile-reader-header {
  position: sticky;
  top: var(--safe-top, 0px);
  z-index: 30;
  display: flex;
  align-items: center;
  gap: 0.375rem;
  min-height: var(--mobile-topbar-h, 50px);
  margin: 0 0 0.5rem;
  padding: 0.25rem 0;
  background: var(--app-rail-vibrancy);
  -webkit-backdrop-filter: blur(24px);
  backdrop-filter: blur(24px);
  border-bottom: 1px solid var(--ui-border-muted);
}
.source-mobile-back {
  min-height: 44px;
  padding-inline: 0.5rem;
  gap: 0.125rem;
  color: var(--ui-primary);
  font-weight: var(--font-weight-medium);
  flex-shrink: 0;
}
.source-mobile-reader-title {
  flex: 1;
  min-width: 0;
  font-family: var(--font-heading);
  font-size: 1rem;
  font-weight: var(--font-weight-semibold);
  color: var(--ui-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.source-mobile-header-tools {
  display: inline-flex;
  align-items: center;
  gap: 0.125rem;
  flex-shrink: 0;
}
.source-mobile-icon-btn {
  min-width: 44px;
  min-height: 44px;
  padding: 0;
  justify-content: center;
  color: var(--ui-text-muted);
}
.source-reader-heading {
  display: flex;
  flex-wrap: wrap;
  gap: 0.75rem 1rem;
  align-items: flex-start;
  justify-content: space-between;
}
.source-reader-identity {
  flex: 1 1 18rem;
  min-width: 0;
  display: grid;
  gap: 0.375rem;
}
.source-title-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}
.source-title-row h2 {
  margin: 0;
  font-family: var(--font-heading);
  font-size: 1.5rem;
  font-weight: var(--font-weight-semibold);
  line-height: 1.3;
  color: var(--ui-text);
  overflow-wrap: anywhere;
}
.source-meta-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.375rem 0.5rem;
  font-size: var(--font-size-caption);
  color: var(--ui-text-muted);
}
.source-meta-item {
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.source-meta-item + .source-meta-item::before,
.source-meta-link::before {
  content: '·';
  margin-right: 0.5rem;
  color: var(--ui-text-dimmed);
}
.source-meta-link {
  min-width: 0;
  max-width: 24rem;
  overflow: hidden;
  color: var(--ui-primary);
  font-size: var(--font-size-caption);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.source-state-chip {
  font-variant-numeric: tabular-nums;
}
.source-ancestry {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.25rem 0.625rem;
  font-size: var(--font-size-meta);
  overflow-wrap: anywhere;
}
.source-ancestry > * {
  min-width: 0;
  overflow-wrap: anywhere;
  text-align: left;
}
.source-ancestry > * + *::before {
  content: '/';
  color: var(--muted);
  padding-right: 0.625rem;
}
.source-actions {
  display: flex;
  gap: 0.375rem;
  align-items: center;
  flex-wrap: wrap;
}
.source-header-actions {
  flex-shrink: 0;
}
.source-split-action {
  display: inline-flex;
  align-items: stretch;
}
.source-split-primary {
  border-top-right-radius: 0;
  border-bottom-right-radius: 0;
}
.source-split-trigger {
  border-top-left-radius: 0;
  border-bottom-left-radius: 0;
  border-left: 1px solid color-mix(in srgb, var(--ui-text-inverted) 24%, transparent);
  min-width: 2rem;
  padding-inline: 0.375rem;
}
.source-more-menu {
  color: var(--ui-text-muted);
}
@media (pointer: coarse) {
  .source-split-trigger {
    min-width: var(--touch-min, 44px);
    min-height: var(--touch-min, 44px);
  }
}
</style>
